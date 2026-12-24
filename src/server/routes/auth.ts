/**
 * Auth de tenants — cadastro de salões, login e Google (Fase 3).
 *
 * Fluxos:
 *   - POST /api/auth/cadastro: cria a conta do salão (e-mail + senha),
 *     o tenant com slug único e o seed próprio. Devolve token + tenant.
 *   - POST /api/auth/login: e-mail + senha -> token + tenant.
 *   - POST /api/auth/google: id_token do Google (GIS), conferido no Google
 *     (core/google.ts: assinatura, aud, iss, exp, e-mail verificado) ->
 *     conta por google_sub ou e-mail, cria o tenant quando é a primeira vez.
 *     Sem GOOGLE_CLIENT_ID, 503.
 *   - POST /api/auth/recuperar: e-mail + PIN do salão -> senha nova.
 *   - POST /api/auth/slug: troca o endereço do tenant uma vez só, antes do
 *     plano pago, movendo TODAS as tabelas do tenant.
 *
 * Limites (core/limite.ts): login e recuperação com 5 erros por e-mail ou
 * 20 por IP em 15 min bloqueiam; cadastro (e-mail ou Google) no máximo 5
 * por IP por hora.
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
  LIMITE_CONTA, LIMITE_IP, LIMITE_CADASTRO, ipDoPedido, segundosBloqueado,
  registrarTentativa, limparTentativas, mensagemBloqueio,
} from "../core/limite.ts";
import { requireOwner } from "../lib/auth.ts";
import { lerPlano, planoPago } from "../lib/plg.ts";
import { seedTenant } from "../seed.ts";
import { getSettings, nomeDaLoja } from "../lib/settings.ts";

export const authRoutes = new Hono();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function tenantSecret(tenant: string): Promise<string> {
  const row = await get<{ jwt_secret: string }>(
    "SELECT jwt_secret FROM owner_auth WHERE tenant_id = ?", [tenant],
  ).catch(() => null);
  if (row?.jwt_secret) return row.jwt_secret;
  const secret = generateJwtSecret();
  await run(
    "INSERT OR IGNORE INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, '', ?)",
    [tenant, secret],
  );
  return secret;
}

async function issueToken(tenant: string, email: string): Promise<string> {
  const secret = await tenantSecret(tenant);
  return signOwnerToken(secret, tenant, 24 * 60 * 60);
}

async function findOrCreateTenantForEmail(
  email: string, nomeEstudio: string, googleSub?: string,
): Promise<{ tenant: string; created: boolean }> {
  const existing = await get<{ tenant_id: string }>(
    "SELECT tenant_id FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (existing?.tenant_id) {
    if (googleSub) {
      await run(
        "UPDATE tenant_contas SET google_sub = ? WHERE email = ?", [googleSub, email],
      );
    }
    return { tenant: existing.tenant_id, created: false };
  }
  let slug = slugifyTenant(nomeEstudio) || slugifyTenant(email.split("@")[0]);
  if (!isValidTenantSlug(slug)) slug = `salao-${Date.now().toString(36)}`;
  let candidate = slug;
  let n = 2;
  while (await get<{ tenant_id: string }>("SELECT tenant_id FROM tenants WHERE tenant_id = ?", [candidate]).catch(() => null)) {
    candidate = `${slug}-${n++}`;
  }
  await run("INSERT INTO tenants (tenant_id, nome, whatsapp) VALUES (?, ?, '')", [candidate, nomeEstudio]);
  await run(
    "INSERT INTO tenant_contas (tenant_id, email, nome, senha_hash, google_sub) VALUES (?, ?, ?, '', ?)",
    [candidate, email, nomeEstudio, googleSub ?? ""],
  );
  await seedTenant(candidate);
  return { tenant: candidate, created: true };
}

authRoutes.post("/api/auth/cadastro", async (c) => {
  const chaveIp = `comecar:${ipDoPedido(c)}`;
  const espera = await segundosBloqueado([chaveIp]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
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
  const { tenant } = await findOrCreateTenantForEmail(email, nomeEstudio);
  const senhaHash = await hashPin(senha);
  await run("UPDATE tenant_contas SET senha_hash = ? WHERE email = ?", [senhaHash, email]);
  await registrarTentativa(chaveIp, LIMITE_CADASTRO);
  const token = await issueToken(tenant, email);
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
  const chaves = [`senha:${email}`, `ip:${ipDoPedido(c)}`];
  const espera = await segundosBloqueado(chaves);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const falhou = async () => {
    await registrarTentativa(chaves[0], LIMITE_CONTA);
    await registrarTentativa(chaves[1], LIMITE_IP);
    return c.json({ error: "Não foi possível criar a senha nova. Confira o e-mail e o PIN." }, 401);
  };
  const conta = await get<{ tenant_id: string }>(
    "SELECT tenant_id FROM tenant_contas WHERE email = ?",
    [email],
  ).catch(() => null);
  if (!conta?.tenant_id) return falhou();
  const row = await get<{ pin_hash: string }>(
    "SELECT pin_hash FROM owner_auth WHERE tenant_id = ?",
    [conta.tenant_id],
  ).catch(() => null);
  if (!row?.pin_hash) return falhou();
  if (!(await verifyPin(pin, row.pin_hash))) return falhou();
  await limparTentativas(chaves[0]);
  await run("UPDATE tenant_contas SET senha_hash = ? WHERE email = ?", [await hashPin(senha), email]);
  return c.json({ ok: true });
});

authRoutes.post("/api/auth/login", async (c) => {
  const body = await c.req.json().catch(() => null) as { email?: string; senha?: string } | null;
  const email = String(body?.email ?? "").trim().toLowerCase();
  const senha = String(body?.senha ?? "");
  if (!EMAIL_RE.test(email) || !senha) return c.json({ error: "E-mail ou senha inválidos." }, 400);
  const chaves = [`senha:${email}`, `ip:${ipDoPedido(c)}`];
  const espera = await segundosBloqueado(chaves);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const conta = await get<{ tenant_id: string; senha_hash: string }>(
    "SELECT tenant_id, senha_hash FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (!conta || !conta.senha_hash || !(await verifyPin(senha, conta.senha_hash))) {
    await registrarTentativa(chaves[0], LIMITE_CONTA);
    await registrarTentativa(chaves[1], LIMITE_IP);
    return c.json({ error: "E-mail ou senha incorretos." }, 401);
  }
  await limparTentativas(chaves[0]);
  if (hashLegado(conta.senha_hash)) {
    await run("UPDATE tenant_contas SET senha_hash = ? WHERE email = ?", [await hashPin(senha), email]);
  }
  const token = await issueToken(conta.tenant_id, email);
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
  const conta = await get<{ tenant_id: string; email: string }>(
    "SELECT tenant_id, email FROM tenant_contas WHERE google_sub = ? OR email = ?", [claims.sub, claims.email],
  ).catch(() => null);
  if (conta) {
    await run("UPDATE tenant_contas SET google_sub = ? WHERE email = ? AND google_sub = ''", [claims.sub, conta.email]);
    const token = await issueToken(conta.tenant_id, conta.email);
    return c.json({ ok: true, token, tenant: conta.tenant_id });
  }
  // Primeira entrada pelo Google cria o salão: conta como cadastro.
  const chaveIp = `comecar:${ipDoPedido(c)}`;
  const espera = await segundosBloqueado([chaveIp]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const nomeEstudio = String(body?.nome_salao ?? claims.nome ?? "").trim() || "Meu salão";
  const { tenant, created } = await findOrCreateTenantForEmail(claims.email, nomeEstudio, claims.sub);
  await registrarTentativa(chaveIp, LIMITE_CADASTRO);
  const token = await issueToken(tenant, claims.email);
  return c.json({ ok: true, token, tenant, created }, created ? 201 : 200);
});

/**
 * Troca o endereço (slug) do salão. Uma vez só, e antes do plano pago:
 * depois disso o endereço já está em cartão, anúncio e na conta do
 * thelinkpays (que é o tenant_id), e quem troca é o suporte. Move TODAS as
 * tabelas do tenant, inclusive plano, uso do mês e configurações.
 */
const TABELAS_DO_TENANT = [
  "tenant_contas", "owner_auth", "configuracoes", "profissionais", "folgas_profissional",
  "servicos", "clientes", "produtos", "pacotes", "pacotes_clientes", "agendamentos",
  "agendamento_produtos", "lembretes_fila", "mensagens_agendadas", "mensagem_envios",
  "tenant_plano", "uso_mensal", "uso_mensal_item",
];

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
  const taken = await get<{ tenant_id: string }>(
    "SELECT tenant_id FROM tenants WHERE tenant_id = ?", [slug],
  ).catch(() => null);
  if (taken) return c.json({ error: "Este endereço já está em uso." }, 409);
  // Linhas soltas do endereço novo (ex.: plano lido por uma visita à
  // vitrine com ?tenant=) bateriam na chave primária no meio da troca.
  for (const table of ["tenant_plano", "uso_mensal", "uso_mensal_item", "configuracoes", "owner_auth"]) {
    await run(`DELETE FROM ${table} WHERE tenant_id = ?`, [slug]);
  }
  await run("UPDATE tenants SET tenant_id = ?, slug_trocado_em = datetime('now') WHERE tenant_id = ?", [slug, tenant]);
  for (const table of TABELAS_DO_TENANT) {
    await run(`UPDATE ${table} SET tenant_id = ? WHERE tenant_id = ?`, [slug, tenant]);
  }
  const conta = await get<{ email: string }>("SELECT email FROM tenant_contas WHERE tenant_id = ?", [slug]).catch(() => null);
  const token = await issueToken(slug, conta?.email ?? "");
  return c.json({ ok: true, tenant: slug, token });
});

authRoutes.get("/api/auth/me", async (c) => {
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  return c.json({ tenant, shopName: await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined) });
});
