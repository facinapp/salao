/**
 * Auth do dono — token por tenant, segredo guardado no D1 (`owner_auth`).
 *
 * Cada tenant tem uma linha em `owner_auth` com o segredo que assina o token
 * dele e, quando o dono usa PIN, o hash do PIN (PBKDF2, core/cripto.ts).
 * Contas de e-mail/senha ou Google têm a linha com `pin_hash` vazio.
 *
 * Não existe modo aberto: sem token válido do próprio tenant, as rotas do
 * dono respondem 401, mesmo que o salão ainda não tenha PIN. Também não
 * existe mais Cloudflare Access nem PIN/segredo global por variável de
 * ambiente (FACIN_OWNER_PIN/FACIN_JWT_SECRET): um PIN do Worker valeria para
 * todos os salões, e o Access aceitava o tenant de qualquer header.
 *
 * O token só vale se foi assinado com o `jwt_secret` deste tenant e traz
 * este tenant no claim.
 */
import { get, query, run } from "../db.ts";
import { signOwnerToken, verifyOwnerToken, hashPin, verifyPin, hashLegado, isValidPin, isValidPinNovo, generateJwtSecret } from "../core/cripto.ts";
import { tenantId, DEFAULT_TENANT } from "./tenancy.ts";

export interface OwnerClaims {
  tenant: string;
  iss?: string;
}

export { isValidPin, isValidPinNovo };

const MSG_PIN_NOVO = "PIN inválido. Use de 6 a 8 dígitos.";

interface OwnerAuthRow {
  pin_hash: string;
  jwt_secret: string;
}

async function getOwnerAuth(tenant: string): Promise<OwnerAuthRow | null> {
  const row = await get<OwnerAuthRow>(
    "SELECT pin_hash, jwt_secret FROM owner_auth WHERE tenant_id = ?",
    [tenant],
  ).catch(() => null);
  return row ?? null;
}

/** O tenant já tem PIN? Uma linha de owner_auth com pin_hash vazio (conta
 * de e-mail/Google) NÃO conta como PIN. */
export async function ownerHasPin(_c: unknown, tenant: string): Promise<boolean> {
  const row = await getOwnerAuth(tenant);
  return row !== null && row.pin_hash !== "";
}

/**
 * Primeiro PIN do tenant piloto (`default`), e só pelo suporte (header
 * `x-facin-suporte` com o FACIN_SUPORTE_TOKEN do Worker). Antes, numa
 * instalação sem nenhuma linha em `owner_auth`, o primeiro visitante criava o
 * PIN do piloto e ficava com ele. Salões de verdade nascem no cadastro já com
 * a linha criada, então nunca passam por aqui, e ninguém "reserva" ou toma
 * um salão criando um PIN para ele. Nunca sobrescreve um acesso existente.
 */
export async function podeCriarPrimeiroPin(tenant: string, peloSuporte: boolean): Promise<boolean> {
  return tenant === DEFAULT_TENANT && peloSuporte;
}

/**
 * Cria o PIN do dono do piloto. `status` 404 quando o tenant não pode criar
 * PIN por aqui (inclusive o `default` sem o segredo do suporte), 409 quando
 * já existe acesso, 400 quando o PIN é inválido. Nunca sobrescreve uma linha
 * existente de `owner_auth`.
 */
export async function setupOwnerPin(
  _c: unknown,
  tenant: string,
  pin: string,
  peloSuporte = false,
): Promise<{ ok: boolean; status?: 400 | 404 | 409; error?: string }> {
  if (!(await podeCriarPrimeiroPin(tenant, peloSuporte))) {
    return { ok: false, status: 404, error: "Salão não encontrado. Para criar o seu, faça o cadastro com e-mail e senha." };
  }
  if (await getOwnerAuth(tenant)) return { ok: false, status: 409, error: "O acesso deste salão já está criado — entre com o PIN ou com a conta." };
  if (!isValidPinNovo(pin)) return { ok: false, status: 400, error: MSG_PIN_NOVO };
  const res = await run(
    "INSERT OR IGNORE INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, ?, ?)",
    [tenant, await hashPin(pin), generateJwtSecret()],
  );
  if (!res.changes) return { ok: false, status: 409, error: "O acesso deste salão já está criado — entre com o PIN ou com a conta." };
  return { ok: true };
}

/** Valida o PIN e devolve o token de sessão (24h). Hash antigo é refeito em PBKDF2. */
export async function loginOwnerPin(
  _c: unknown,
  tenant: string,
  pin: string,
): Promise<{ ok: boolean; token?: string; error?: string }> {
  if (!isValidPin(pin)) return { ok: false, error: "PIN inválido." };
  const row = await getOwnerAuth(tenant);
  if (!row || !row.pin_hash) return { ok: false, error: "Nenhum PIN criado para este salão." };
  if (!(await verifyPin(pin, row.pin_hash))) {
    return { ok: false, error: "PIN incorreto." };
  }
  if (hashLegado(row.pin_hash)) {
    await run("UPDATE owner_auth SET pin_hash = ?, updated_at = datetime('now') WHERE tenant_id = ?", [await hashPin(pin), tenant])
      .catch(() => undefined);
  }
  return { ok: true, token: await signOwnerToken(row.jwt_secret, tenant, 24 * 60 * 60) };
}

/**
 * Valida o token do dono de um pedido. Devolve os claims ou null.
 * Só o Bearer assinado com o segredo do tenant do pedido passa.
 */
export async function verifyOwner(
  c: { env?: Record<string, unknown>; req?: { header?: (name: string) => string | undefined } },
): Promise<OwnerClaims | null> {
  const tenant = tenantId(c);
  const auth = c.req?.header?.("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return null;
  const row = await getOwnerAuth(tenant);
  if (!row?.jwt_secret) return null;
  if (!(await verifyOwnerToken(token, row.jwt_secret, tenant))) return null;
  return { tenant, iss: "facin" };
}

/** Guarda de rota do dono: sem login válido, null (a rota responde 401). */
export async function requireOwner(
  c: { env?: Record<string, unknown>; req?: { header?: (name: string) => string | undefined } },
): Promise<OwnerClaims | null> {
  return verifyOwner(c);
}

/** Guarda das rotas `/api/owner/*`. Mesma regra de `requireOwner`. */
export async function requireOwnerStrict(
  c: { env?: Record<string, unknown>; req?: { header?: (name: string) => string | undefined } },
): Promise<OwnerClaims | null> {
  return verifyOwner(c);
}

/**
 * PIN de um salão que entrou pela conta (e-mail/Google): só com o token do
 * dono, e só quando ainda não há PIN. PIN novo tem de 6 a 8 dígitos (o de
 * 4 cai por tentativa e erro); os antigos de 4 continuam entrando no login.
 * Trocar um PIN existente pede o PIN atual ou a senha (`trocarPin`).
 */
export async function criarPinDaConta(
  tenant: string,
  pin: string,
): Promise<{ ok: boolean; status?: 400 | 409; error?: string }> {
  if (!isValidPinNovo(pin)) return { ok: false, status: 400, error: MSG_PIN_NOVO };
  const res = await run(
    "UPDATE owner_auth SET pin_hash = ?, updated_at = datetime('now') WHERE tenant_id = ? AND pin_hash = ''",
    [await hashPin(pin), tenant],
  );
  if (!res.changes) return { ok: false, status: 409, error: "PIN já criado para este salão." };
  return { ok: true };
}

/**
 * Gira o segredo do tenant: todo token emitido antes para de valer. Usado
 * depois de trocar senha ou PIN. Devolve um token novo (24h) para quem fez a
 * troca continuar logado.
 */
export async function girarSegredo(tenant: string): Promise<string> {
  const segredo = generateJwtSecret();
  await run(
    "UPDATE owner_auth SET jwt_secret = ?, updated_at = datetime('now') WHERE tenant_id = ?",
    [segredo, tenant],
  );
  return signOwnerToken(segredo, tenant, 24 * 60 * 60);
}

/**
 * Troca (ou tira) o PIN de um salão que já tem PIN. Exige o PIN atual OU a
 * senha da conta do salão: o token sozinho não basta, senão quem pegou um
 * token (ou quem plantou um PIN no setup aberto antigo) ficaria com o salão.
 * `pinNovo` vazio tira o PIN. Quem chama conta a tentativa antes (limite).
 */
export async function trocarPin(
  tenant: string,
  credencial: { pinAtual?: string; senha?: string },
  pinNovo: string,
): Promise<{ ok: boolean; status?: 400 | 401 | 404; error?: string }> {
  if (pinNovo !== "" && !isValidPinNovo(pinNovo)) return { ok: false, status: 400, error: MSG_PIN_NOVO };
  const row = await getOwnerAuth(tenant);
  if (!row) return { ok: false, status: 404, error: "Salão não encontrado." };
  let confere = false;
  if (credencial.pinAtual && row.pin_hash) confere = await verifyPin(credencial.pinAtual, row.pin_hash);
  if (!confere && credencial.senha) {
    const contas = await query<{ senha_hash: string }>(
      "SELECT senha_hash FROM tenant_contas WHERE tenant_id = ? AND senha_hash <> ''", [tenant],
    ).catch(() => []);
    for (const conta of contas) {
      if (await verifyPin(credencial.senha, conta.senha_hash)) { confere = true; break; }
    }
  }
  if (!confere) return { ok: false, status: 401, error: "Confira o PIN atual ou a senha da conta." };
  await run(
    "UPDATE owner_auth SET pin_hash = ?, updated_at = datetime('now') WHERE tenant_id = ?",
    [pinNovo ? await hashPin(pinNovo) : "", tenant],
  );
  return { ok: true };
}
