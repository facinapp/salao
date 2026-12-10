/**
 * Auth de tenants — cadastro de salões, login e Google (Fase 3).
 *
 * Fluxos:
 *   - POST /api/auth/cadastro: cria a conta do salão (e-mail + senha),
 *     o tenant com slug único e o seed próprio. Devolve token + tenant.
 *   - POST /api/auth/login: e-mail + senha -> token + tenant.
 *   - POST /api/auth/google: id_token do Google (GIS) -> conta por
 *     google_sub, cria o tenant quando é a primeira vez.
 *   - POST /api/auth/access/token: o Access já autenticou (JWT válido no
 *     header) -> token do app para o tenant do e-mail, criando a conta
 *     quando é a primeira vez.
 *   - POST /api/auth/access/cadastro: idem, com o nome do salão.
 *   - POST /api/auth/tenants: cria um tenant novo para a conta logada.
 *   - POST /api/auth/slug: troca o slug do tenant (único, sem quebrar
 *     os agendamentos antigos, que seguem o tenant_id interno).
 *
 * O token é um JWT HMAC com o segredo do tenant (owner_auth) ou, para
 * tenants sem PIN, um segredo derivado do e-mail — o login por conta
 * nunca depende do PIN do painel.
 */
import { Hono } from "hono";
import { get, run } from "../db.ts";
import { tenantId, slugifyTenant, isValidTenantSlug } from "../lib/tenancy.ts";
import { verifyAccessRequest } from "../lib/access.ts";
import { signOwnerToken, hashPin, verifyPin, isValidPin } from "../lib/owner-crypto.ts";
import { seedTenant } from "../seed.ts";
import { getSettings } from "../lib/settings.ts";

export const authRoutes = new Hono();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function tenantSecret(tenant: string): Promise<string> {
  const row = await get<{ jwt_secret: string }>(
    "SELECT jwt_secret FROM owner_auth WHERE tenant_id = ?", [tenant],
  ).catch(() => null);
  if (row?.jwt_secret) return row.jwt_secret;
  const secret = crypto.randomUUID() + crypto.randomUUID();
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

function parseGoogleIdToken(idToken: string): { sub?: string; email?: string; name?: string } | null {
  try {
    const parts = idToken.split(".");
    if (parts.length !== 3) return null;
    const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4)), (ch) => ch.charCodeAt(0)),
      ),
    ) as { sub?: string; email?: string; name?: string };
    return payload;
  } catch {
    return null;
  }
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
  const conta = await get<{ tenant_id: string }>(
    "SELECT tenant_id FROM tenant_contas WHERE email = ?",
    [email],
  ).catch(() => null);
  if (!conta?.tenant_id) {
    return c.json({ error: "Não foi possível criar a senha nova. Confira o e-mail e o PIN." }, 401);
  }
  const row = await get<{ pin_hash: string }>(
    "SELECT pin_hash FROM owner_auth WHERE tenant_id = ?",
    [conta.tenant_id],
  ).catch(() => null);
  if (!row?.pin_hash) {
    return c.json({ error: "Este salão ainda não tem PIN. Entre com a senha ou crie o PIN na primeira visita ao painel." }, 400);
  }
  if (!(await verifyPin(pin, row.pin_hash))) {
    return c.json({ error: "Não foi possível criar a senha nova. Confira o e-mail e o PIN." }, 401);
  }
  await run("UPDATE tenant_contas SET senha_hash = ? WHERE email = ?", [await hashPin(senha), email]);
  return c.json({ ok: true });
});

authRoutes.post("/api/auth/login", async (c) => {
  const body = await c.req.json().catch(() => null) as { email?: string; senha?: string } | null;
  const email = String(body?.email ?? "").trim().toLowerCase();
  const senha = String(body?.senha ?? "");
  if (!EMAIL_RE.test(email) || !senha) return c.json({ error: "E-mail ou senha inválidos." }, 400);
  const conta = await get<{ tenant_id: string; senha_hash: string }>(
    "SELECT tenant_id, senha_hash FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (!conta || !conta.senha_hash) return c.json({ error: "E-mail ou senha incorretos." }, 401);
  if (!(await verifyPin(senha, conta.senha_hash))) {
    return c.json({ error: "E-mail ou senha incorretos." }, 401);
  }
  const token = await issueToken(conta.tenant_id, email);
  return c.json({ ok: true, token, tenant: conta.tenant_id });
});

authRoutes.post("/api/auth/google", async (c) => {
  const body = await c.req.json().catch(() => null) as { id_token?: string; nome_salao?: string } | null;
  const claims = parseGoogleIdToken(String(body?.id_token ?? ""));
  if (!claims?.sub || !claims.email) return c.json({ error: "Login do Google inválido." }, 400);
  const bySub = await get<{ tenant_id: string; email: string }>(
    "SELECT tenant_id, email FROM tenant_contas WHERE google_sub = ?", [claims.sub],
  ).catch(() => null);
  if (bySub) {
    const token = await issueToken(bySub.tenant_id, bySub.email);
    return c.json({ ok: true, token, tenant: bySub.tenant_id });
  }
  const nomeEstudio = String(body?.nome_salao ?? claims.name ?? "Meu salão").trim();
  const { tenant, created } = await findOrCreateTenantForEmail(claims.email, nomeEstudio, claims.sub);
  const token = await issueToken(tenant, claims.email);
  return c.json({ ok: true, token, tenant, created }, created ? 201 : 200);
});

authRoutes.post("/api/auth/access/token", async (c) => {
  const access = await verifyAccessRequest(c);
  if (!access) return c.json({ error: "Login do Access inválido." }, 401);
  const { tenant } = await findOrCreateTenantForEmail(access.email, "Meu salão");
  const token = await issueToken(tenant, access.email);
  return c.json({ ok: true, token, tenant });
});

authRoutes.post("/api/auth/access/cadastro", async (c) => {
  const access = await verifyAccessRequest(c);
  if (!access) return c.json({ error: "Login do Access inválido." }, 401);
  const body = await c.req.json().catch(() => null) as { nome_salao?: string } | null;
  const nomeEstudio = String(body?.nome_salao ?? "Meu salão").trim();
  const { tenant, created } = await findOrCreateTenantForEmail(access.email, nomeEstudio);
  const token = await issueToken(tenant, access.email);
  return c.json({ ok: true, token, tenant, created }, created ? 201 : 200);
});

authRoutes.post("/api/auth/tenants", async (c) => {
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { nome_salao?: string; email?: string } | null;
  const nomeEstudio = String(body?.nome_salao ?? "").trim();
  const email = String(body?.email ?? "").trim().toLowerCase();
  if (nomeEstudio.length < 2) return c.json({ error: "Informe o nome do salão." }, 400);
  const { tenant: novo, created } = await findOrCreateTenantForEmail(email || `${tenant}@facin.app`, nomeEstudio);
  return c.json({ ok: true, tenant: novo, created }, created ? 201 : 200);
});

authRoutes.post("/api/auth/slug", async (c) => {
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { slug?: string } | null;
  const slug = String(body?.slug ?? "").trim().toLowerCase();
  if (!isValidTenantSlug(slug)) return c.json({ error: "Slug inválido. Use letras minúsculas, números e hífen." }, 400);
  const taken = await get<{ tenant_id: string }>(
    "SELECT tenant_id FROM tenants WHERE tenant_id = ?", [slug],
  ).catch(() => null);
  if (taken) return c.json({ error: "Este endereço já está em uso." }, 409);
  await run("UPDATE tenants SET tenant_id = ? WHERE tenant_id = ?", [slug, tenant]);
  await run("UPDATE tenant_contas SET tenant_id = ? WHERE tenant_id = ?", [slug, tenant]);
  for (const table of ["profissionais", "folgas_profissional", "servicos", "clientes", "produtos", "pacotes", "pacotes_clientes", "agendamentos", "agendamento_produtos", "lembretes_fila", "mensagens_agendadas", "mensagem_envios", "configuracoes", "owner_auth"]) {
    await run(`UPDATE ${table} SET tenant_id = ? WHERE tenant_id = ?`, [slug, tenant]).catch(() => null);
  }
  return c.json({ ok: true, tenant: slug });
});

authRoutes.get("/api/auth/me", async (c) => {
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  return c.json({ tenant, shopName: settings.nome || "Salão Piloto" });
});
