/**
 * Auth de tenants — cadastro de salões, login e Google (Fase 3).
 *
 * Fluxos:
 *   - POST /api/auth/cadastro: cria a conta do salão (e-mail + senha),
 *     o tenant com slug único e o seed próprio. Devolve token + tenant.
 *   - POST /api/auth/login: e-mail + senha -> token + tenant.
 *   - POST /api/auth/google: id_token do Google (GIS), conferido no Google
 *     (core/google.ts: assinatura, aud, iss, exp, e-mail verificado) ->
 *     conta pelo google_sub. Um e-mail que já tem conta com senha e sem
 *     Google NÃO é ligado nem entra (409: entre com a senha); senão alguém
 *     cadastrado antes com o e-mail da vítima ficaria com a loja dela.
 *     Cria o tenant quando é a primeira vez. Sem GOOGLE_CLIENT_ID, 503.
 *   - POST /api/auth/recuperar: e-mail + PIN do salão -> senha nova. Gira o
 *     segredo do tenant: todo token antigo para de valer.
 *   - POST /api/auth/slug: troca o endereço do tenant uma vez só, antes do
 *     plano pago, movendo TODAS as tabelas do tenant. Endereço com qualquer
 *     dado (mesmo de salão antigo sem linha em `tenants`) está em uso: 409,
 *     e nada do endereço de destino é apagado.
 *
 * Limites (core/limite.ts, `tentar` conta ANTES de conferir, então rajada
 * em paralelo não passa): login e recuperação com 5 erros por conta ou 20
 * por IP em 15 min bloqueiam, e cada bloqueio seguido dobra; o PIN usa a
 * mesma chave `pin:<tenant>` aqui e em /api/owner/login. Cadastro (e-mail ou
 * Google) no máximo 5 por IP por hora.
 *
 * O token é um JWT HMAC com o segredo do tenant (`owner_auth.jwt_secret`),
 * criado junto com a conta. O login por conta nunca depende do PIN.
 */
import { Hono } from "hono";
import { get, run } from "../db.ts";
import { tenantId, slugifyTenant, isValidTenantSlug } from "../lib/tenancy.ts";
import { signOwnerToken, hashPin, verifyPin, hashLegado, isValidPin, generateJwtSecret } from "../core/cripto.ts";
import { verificarIdTokenGoogle } from "../core/google.ts";
import {
  LIMITE_CONTA, LIMITE_IP, LIMITE_CADASTRO, ipDoPedido, tentar, limparTentativas, mensagemBloqueio,
} from "../core/limite.ts";
import { requireOwner, girarSegredo } from "../lib/auth.ts";
import { lerPlano, planoPago } from "../lib/plg.ts";
import { thelinkpaysLigado, planoThelinkpays } from "../lib/thelinkpays.ts";
import { seedTenant } from "../seed.ts";
import { getSettings, nomeDaLoja } from "../lib/settings.ts";

export const authRoutes = new Hono();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Segredo do tenant que JÁ existe (login). Nunca cria: quem cria é o cadastro. */
async function tenantSecret(tenant: string): Promise<string | null> {
  const row = await get<{ jwt_secret: string }>(
    "SELECT jwt_secret FROM owner_auth WHERE tenant_id = ?", [tenant],
  ).catch(() => null);
  return row?.jwt_secret || null;
}

async function issueToken(tenant: string): Promise<string | null> {
  const secret = await tenantSecret(tenant);
  if (!secret) return null;
  return signOwnerToken(secret, tenant, 24 * 60 * 60);
}

/**
 * Tabelas em que um endereço (slug) deixa marca. Endereço com linha em
 * QUALQUER uma delas está em uso, mesmo sem linha em `tenants` (salão antigo
 * criado pelo setup de PIN, antes do cadastro). Mesma lista que a troca de
 * endereço move.
 */
const TABELAS_DO_TENANT = [
  "tenant_contas", "owner_auth", "configuracoes", "profissionais", "folgas_profissional",
  "servicos", "clientes", "produtos", "pacotes", "pacotes_clientes", "agendamentos",
  "agendamento_produtos", "lembretes_fila", "mensagens_agendadas", "mensagem_envios",
  "tenant_plano", "uso_mensal", "uso_mensal_item",
];

/**
 * O endereço está livre? Livre só quando nenhuma tabela tem linha dele. A
 * única exceção é a linha de `tenant_plano` grátis que uma visita à vitrine
 * criava sozinha para qualquer `?tenant=` (`soLinhaSolta`): ela pode ser
 * apagada, e só ela.
 */
export async function enderecoEmUso(slug: string): Promise<{ emUso: boolean; soLinhaSolta: boolean }> {
  if (await get("SELECT tenant_id FROM tenants WHERE tenant_id = ?", [slug])) return { emUso: true, soLinhaSolta: false };
  // Endereço antigo de um salão que trocou: reservado para sempre.
  if (await get("SELECT slug FROM slugs_antigos WHERE slug = ?", [slug])) return { emUso: true, soLinhaSolta: false };
  let solta = false;
  for (const tabela of TABELAS_DO_TENANT) {
    const row = await get<{ n: number }>(`SELECT COUNT(*) as n FROM ${tabela} WHERE tenant_id = ?`, [slug]);
    if ((row?.n ?? 0) === 0) continue;
    if (tabela !== "tenant_plano") return { emUso: true, soLinhaSolta: false };
    const plano = await get<{ plano: string; origem: string }>(
      "SELECT plano, origem FROM tenant_plano WHERE tenant_id = ?", [slug],
    );
    if (plano?.plano !== "gratis" || plano.origem !== "manual") return { emUso: true, soLinhaSolta: false };
    solta = true;
  }
  return { emUso: false, soLinhaSolta: solta };
}

/** Apaga a linha solta de plano grátis de um endereço livre (ver enderecoEmUso). */
async function apagarLinhaSolta(slug: string): Promise<void> {
  await run(
    "DELETE FROM tenant_plano WHERE tenant_id = ? AND plano = 'gratis' AND origem = 'manual'", [slug],
  );
}

/**
 * Cria o salão de uma conta nova num endereço livre. O endereço vem do nome
 * e ganha -2, -3... quando já está em uso (inclusive por salão antigo sem
 * linha em `tenants`). O segredo do token é sempre novo: nunca o de outro
 * salão. Devolve null quando o e-mail já tem conta.
 */
async function criarSalaoDaConta(
  email: string, nomeEstudio: string, senhaHash: string, googleSub: string,
): Promise<string | null> {
  let slug = slugifyTenant(nomeEstudio) || slugifyTenant(email.split("@")[0]);
  if (!isValidTenantSlug(slug)) slug = `salao-${Date.now().toString(36)}`;
  for (let n = 1; n < 200; n++) {
    const candidate = n === 1 ? slug : `${slug}-${n}`;
    const uso = await enderecoEmUso(candidate);
    if (uso.emUso) continue;
    if (uso.soLinhaSolta) await apagarLinhaSolta(candidate);
    // INSERT simples: se dois cadastros correrem para o mesmo endereço, o
    // segundo bate na chave primária e tenta o próximo.
    const criado = await run(
      "INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp) VALUES (?, ?, '')", [candidate, nomeEstudio],
    );
    if (!criado.changes) continue;
    const segredo = await run(
      "INSERT OR IGNORE INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, '', ?)",
      [candidate, generateJwtSecret()],
    );
    if (!segredo.changes) {
      await run("DELETE FROM tenants WHERE tenant_id = ? AND slug_trocado_em = ''", [candidate]);
      continue;
    }
    const conta = await run(
      "INSERT OR IGNORE INTO tenant_contas (tenant_id, email, nome, senha_hash, google_sub) VALUES (?, ?, ?, ?, ?)",
      [candidate, email, nomeEstudio, senhaHash, googleSub],
    );
    if (!conta.changes) {
      // E-mail cadastrado no meio do caminho: desfaz só o que acabou de criar.
      await run("DELETE FROM owner_auth WHERE tenant_id = ?", [candidate]);
      await run("DELETE FROM tenants WHERE tenant_id = ?", [candidate]);
      return null;
    }
    await seedTenant(candidate);
    return candidate;
  }
  throw new Error("sem endereço livre para o salão");
}

authRoutes.post("/api/auth/cadastro", async (c) => {
  const body = await c.req.json().catch(() => null) as {
    email?: string; senha?: string; nome?: string; nome_salao?: string;
  } | null;
  const email = String(body?.email ?? "").trim().toLowerCase();
  const senha = String(body?.senha ?? "");
  const nomeEstudio = String(body?.nome_salao ?? body?.nome ?? "").trim();
  if (!EMAIL_RE.test(email)) return c.json({ error: "E-mail inválido." }, 400);
  if (senha.length < 6) return c.json({ error: "A senha precisa de pelo menos 6 caracteres." }, 400);
  if (nomeEstudio.length < 2) return c.json({ error: "Informe o nome do salão." }, 400);
  const dupe = await get<{ email: string }>(
    "SELECT email FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (dupe) return c.json({ error: "Este e-mail já tem conta." }, 409);
  // Conta só o cadastro que vai ser criado: erro de digitação e e-mail
  // repetido não gastam o limite de quem está atrás do mesmo IP.
  const espera = await tentar([[`comecar:${ipDoPedido(c)}`, LIMITE_CADASTRO]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const tenant = await criarSalaoDaConta(email, nomeEstudio, await hashPin(senha), "");
  if (!tenant) return c.json({ error: "Este e-mail já tem conta." }, 409);
  const token = await issueToken(tenant);
  return c.json({ ok: true, token, tenant }, 201);
});

authRoutes.post("/api/auth/recuperar", async (c) => {
  const body = await c.req.json().catch(() => null) as {
    email?: string; pin?: string; senha?: string;
  } | null;
  const email = String(body?.email ?? "").trim().toLowerCase();
  const pin = String(body?.pin ?? "").trim();
  const senha = String(body?.senha ?? "");
  if (!EMAIL_RE.test(email) || !isValidPin(pin) || senha.length < 6) {
    return c.json({ error: "Informe o e-mail, o PIN do salão e uma senha com pelo menos 6 caracteres." }, 400);
  }
  // Chave própria (`recuperar:`), não a do login por senha: errar aqui não
  // tranca o login da dona com a senha. O PIN conta em `pin:<tenant>` abaixo.
  const chaveConta = `recuperar:${email}`;
  const espera = await tentar([[chaveConta, LIMITE_CONTA], [`ip:${ipDoPedido(c)}`, LIMITE_IP]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const falhou = () => c.json({ error: "Não foi possível criar a senha nova. Confira o e-mail e o PIN." }, 401);
  const conta = await get<{ tenant_id: string }>(
    "SELECT tenant_id FROM tenant_contas WHERE email = ?",
    [email],
  ).catch(() => null);
  if (!conta?.tenant_id) return falhou();
  // O palpite de PIN conta na mesma chave do login por PIN (/api/owner/login):
  // trocar de rota não dá palpites extras.
  const chavePin = `pin:${conta.tenant_id}`;
  const esperaPin = await tentar([[chavePin, LIMITE_CONTA]]);
  if (esperaPin > 0) return c.json({ error: mensagemBloqueio(esperaPin) }, 429);
  const row = await get<{ pin_hash: string }>(
    "SELECT pin_hash FROM owner_auth WHERE tenant_id = ?",
    [conta.tenant_id],
  ).catch(() => null);
  if (!row?.pin_hash) return falhou();
  if (!(await verifyPin(pin, row.pin_hash))) return falhou();
  await limparTentativas(chaveConta);
  await limparTentativas(chavePin);
  await limparTentativas(`senha:${email}`);
  await run("UPDATE tenant_contas SET senha_hash = ? WHERE email = ?", [await hashPin(senha), email]);
  // Senha nova derruba toda sessão aberta (inclusive a de quem usou o PIN antes).
  const token = await girarSegredo(conta.tenant_id);
  return c.json({ ok: true, token, tenant: conta.tenant_id });
});

authRoutes.post("/api/auth/login", async (c) => {
  const body = await c.req.json().catch(() => null) as { email?: string; senha?: string } | null;
  const email = String(body?.email ?? "").trim().toLowerCase();
  const senha = String(body?.senha ?? "");
  if (!EMAIL_RE.test(email) || !senha) return c.json({ error: "E-mail ou senha inválidos." }, 400);
  const chaveConta = `senha:${email}`;
  const espera = await tentar([[chaveConta, LIMITE_CONTA], [`ip:${ipDoPedido(c)}`, LIMITE_IP]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const conta = await get<{ tenant_id: string; senha_hash: string }>(
    "SELECT tenant_id, senha_hash FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (!conta || !conta.senha_hash || !(await verifyPin(senha, conta.senha_hash))) {
    return c.json({ error: "E-mail ou senha incorretos." }, 401);
  }
  await limparTentativas(chaveConta);
  if (hashLegado(conta.senha_hash)) {
    await run("UPDATE tenant_contas SET senha_hash = ? WHERE email = ?", [await hashPin(senha), email]);
  }
  const token = await issueToken(conta.tenant_id);
  if (!token) return c.json({ error: "O acesso deste salão está incompleto. Fale com o suporte." }, 409);
  return c.json({ ok: true, token, tenant: conta.tenant_id });
});

authRoutes.post("/api/auth/google", async (c) => {
  const clientId = (c.env as Record<string, unknown> | undefined)?.GOOGLE_CLIENT_ID;
  if (typeof clientId !== "string" || !clientId) {
    return c.json({ error: "O login com Google ainda não foi configurado — entre com e-mail e senha." }, 503);
  }
  const body = await c.req.json().catch(() => null) as { id_token?: string; nome_salao?: string } | null;
  const claims = await verificarIdTokenGoogle(clientId, String(body?.id_token ?? ""));
  if (!claims) return c.json({ error: "Não consegui confirmar sua conta Google — tente de novo." }, 401);
  const email = claims.email.trim().toLowerCase();
  const entrar = async (tenant: string) => {
    const token = await issueToken(tenant);
    if (!token) return c.json({ error: "O acesso deste salão está incompleto. Fale com o suporte." }, 409);
    return c.json({ ok: true, token, tenant });
  };
  // 1. A conta já ligada a ESTE Google, e só se o e-mail confirmado pelo
  // Google for o da conta: um `google_sub` gravado pelo código antigo (que
  // não conferia o token) pode ser de quem plantou o próprio Google na conta
  // da vítima. E-mail diferente → 409, sem token.
  const ligada = await get<{ tenant_id: string; email: string }>(
    "SELECT tenant_id, email FROM tenant_contas WHERE google_sub = ? AND google_sub <> ''", [claims.sub],
  ).catch(() => null);
  if (ligada) {
    if (String(ligada.email ?? "").trim().toLowerCase() !== email) {
      return c.json({ error: "Esta conta Google não é a do salão. Entre com o e-mail e a senha ou fale com o suporte." }, 409);
    }
    return entrar(ligada.tenant_id);
  }
  // 2. O e-mail já tem conta e não está ligado a este Google.
  const porEmail = await get<{ tenant_id: string; senha_hash: string; google_sub: string | null }>(
    "SELECT tenant_id, senha_hash, google_sub FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (porEmail) {
    // Conta com senha (ou ligada a outro Google): o e-mail do cadastro nunca
    // foi confirmado, então não dá para saber se é da mesma pessoa. Entra
    // com a senha; o Google não liga sozinho.
    if (porEmail.senha_hash || (porEmail.google_sub ?? "") !== "") {
      return c.json({ error: "Este e-mail já tem conta com senha. Entre com o e-mail e a senha." }, 409);
    }
    // Conta só Google de antes da correção (o vínculo antigo foi limpo na
    // migração 0002): religa pelo e-mail que o Google acabou de confirmar.
    await run(
      "UPDATE tenant_contas SET google_sub = ? WHERE email = ? AND senha_hash = '' AND COALESCE(google_sub, '') = ''",
      [claims.sub, email],
    );
    return entrar(porEmail.tenant_id);
  }
  // 3. Primeira entrada pelo Google cria o salão: conta como cadastro.
  const espera = await tentar([[`comecar:${ipDoPedido(c)}`, LIMITE_CADASTRO]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const nomeEstudio = String(body?.nome_salao ?? claims.nome ?? "").trim() || "Meu salão";
  const tenant = await criarSalaoDaConta(email, nomeEstudio, "", claims.sub);
  if (!tenant) return c.json({ error: "Este e-mail já tem conta. Entre com o e-mail e a senha." }, 409);
  const token = await issueToken(tenant);
  return c.json({ ok: true, token, tenant, created: true }, 201);
});

/**
 * Troca o endereço (slug) do salão. Uma vez só, e antes do plano pago:
 * depois disso o endereço já está em cartão, anúncio e na conta do
 * thelinkpays (que é o tenant_id), e quem troca é o suporte. Move TODAS as
 * tabelas do tenant, inclusive plano, uso do mês e configurações.
 *
 * O endereço novo tem de estar livre em TODAS as tabelas (enderecoEmUso):
 * salão antigo sem linha em `tenants` também está em uso (409). Nada do
 * endereço de destino é apagado, exceto a linha solta de plano grátis.
 * O endereço antigo fica em `slugs_antigos` para sempre: nenhum cadastro ou
 * troca o pega, e as rotas públicas nele respondem 404 (sem linha em
 * `tenants`), sem criar nada.
 */
authRoutes.post("/api/auth/slug", async (c) => {
  const tenant = tenantId(c);
  if (!(await requireOwner(c as never))) return c.json({ error: "Login necessário." }, 401);
  const body = await c.req.json().catch(() => null) as { slug?: string } | null;
  const slug = String(body?.slug ?? "").trim().toLowerCase();
  if (!isValidTenantSlug(slug)) return c.json({ error: "Slug inválido. Use letras minúsculas, números e hífen." }, 400);
  if (slug === tenant) return c.json({ error: "Este já é o endereço do salão." }, 400);
  const atual = await get<{ slug_trocado_em: string }>(
    "SELECT slug_trocado_em FROM tenants WHERE tenant_id = ?", [tenant],
  ).catch(() => null);
  if (!atual || atual.slug_trocado_em) {
    return c.json({ error: "O endereço já foi trocado uma vez. Para trocar de novo, fale com o suporte." }, 403);
  }
  if (planoPago(await lerPlano(tenant))) {
    return c.json({ error: "Com o plano pago ativo, a troca de endereço é feita pelo suporte." }, 403);
  }
  // A conta no thelinkpays é o tenant_id: quem pagou e ainda não voltou ao
  // painel tem o plano local grátis. Confere lá antes de soltar o endereço.
  if (thelinkpaysLigado()) {
    const remoto = await planoThelinkpays(tenant);
    if (!remoto) return c.json({ error: "Não consegui conferir o plano agora. Tente de novo em alguns minutos." }, 503);
    if (remoto.plan === "paid") {
      return c.json({ error: "Com o plano pago ativo, a troca de endereço é feita pelo suporte." }, 403);
    }
  }
  const uso = await enderecoEmUso(slug);
  if (uso.emUso) return c.json({ error: "Este endereço já está em uso." }, 409);
  if (uso.soLinhaSolta) await apagarLinhaSolta(slug);
  // Reserva o endereço antigo ANTES de soltá-lo: nenhum cadastro pega o
  // endereço no meio da troca. Duas trocas ao mesmo tempo do mesmo salão:
  // só a primeira grava a reserva; a outra para aqui (409) e não divide as
  // tabelas entre dois endereços.
  const reserva = await run(
    "INSERT OR IGNORE INTO slugs_antigos (slug, tenant_id) VALUES (?, ?)", [tenant, slug],
  );
  if (!reserva.changes) return c.json({ error: "O endereço já está sendo trocado. Recarregue a página." }, 409);
  // Troca condicional: só o pedido que muda a linha de `tenants` (ainda não
  // trocada, endereço novo livre pela chave primária) move o resto.
  const trocou = await run(
    "UPDATE OR IGNORE tenants SET tenant_id = ?, slug_trocado_em = datetime('now') WHERE tenant_id = ? AND slug_trocado_em = ''",
    [slug, tenant],
  ).catch(() => ({ changes: 0 }));
  if (!trocou.changes) {
    await run("DELETE FROM slugs_antigos WHERE slug = ? AND tenant_id = ?", [tenant, slug]);
    return c.json({ error: "Este endereço já está em uso." }, 409);
  }
  for (const table of TABELAS_DO_TENANT) {
    await run(`UPDATE ${table} SET tenant_id = ? WHERE tenant_id = ?`, [slug, tenant]);
  }
  const token = await issueToken(slug);
  return c.json({ ok: true, tenant: slug, token });
});

authRoutes.get("/api/auth/me", async (c) => {
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  return c.json({ tenant, shopName: await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined) });
});
