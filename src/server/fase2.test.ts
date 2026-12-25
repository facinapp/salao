import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { makeTestDb } from "./test-db.ts";
import { comoDono } from "./test-helpers.ts";

function setup() {
  const { db, sqlite } = makeTestDb();
  const app = createApp();
  const env = { DB: db as never, FACIN_SUPORTE_TOKEN: "suporte-teste" };
  const req = async (path: string, init?: RequestInit, headers?: Record<string, string>) => {
    const res = await app.request(path, { ...init, headers: { "content-type": "application/json", ...(await comoDono(sqlite, path, headers ?? {})) } }, env);
    const body = await res.json().catch(() => ({}));
    return { res, body: body as Record<string, any> };
  };
  return { req, sqlite };
}

/** O primeiro PIN do piloto só nasce pelo suporte. */
const SUPORTE = { "x-facin-suporte": "suporte-teste" };

test("fase2: status sem PIN diz que não há PIN; painel sem token é 401", async () => {
  const { req } = setup();
  const status = await req("/api/owner/status");
  assert.equal(status.res.status, 200);
  assert.equal(status.body.hasPin, false);
  // Sem PIN não há modo aberto: sem token, 401.
  const resumo = await req("/api/owner/resumo", undefined, { authorization: "" });
  assert.equal(resumo.res.status, 401);
});

test("fase2: PIN do piloto só pelo suporte, de 6 a 8 dígitos; segundo setup dá 409, login errado dá 401", async () => {
  const { req } = setup();
  // Sem o segredo do suporte, o setup anônimo do piloto não existe (404).
  const anonimo = await req("/api/owner/setup", { method: "POST", body: JSON.stringify({ pin: "123456" }) });
  assert.equal(anonimo.res.status, 404);
  const segredoErrado = await req("/api/owner/setup", { method: "POST", body: JSON.stringify({ pin: "123456" }) }, { "x-facin-suporte": "chute" });
  assert.equal(segredoErrado.res.status, 404);
  const bad = await req("/api/owner/setup", { method: "POST", body: JSON.stringify({ pin: "12" }) }, SUPORTE);
  assert.equal(bad.res.status, 400);
  // PIN novo de 4 dígitos não vale mais (cai por tentativa e erro).
  const quatro = await req("/api/owner/setup", { method: "POST", body: JSON.stringify({ pin: "1234" }) }, SUPORTE);
  assert.equal(quatro.res.status, 400);
  const created = await req("/api/owner/setup", { method: "POST", body: JSON.stringify({ pin: "123456" }) }, SUPORTE);
  assert.equal(created.res.status, 200);
  const again = await req("/api/owner/setup", { method: "POST", body: JSON.stringify({ pin: "567890" }) }, SUPORTE);
  assert.equal(again.res.status, 409);
  const wrong = await req("/api/owner/login", { method: "POST", body: JSON.stringify({ pin: "999999" }) });
  assert.equal(wrong.res.status, 401);
  const ok = await req("/api/owner/login", { method: "POST", body: JSON.stringify({ pin: "123456" }) });
  assert.equal(ok.res.status, 200);
  assert.ok(typeof ok.body.token === "string" && ok.body.token.split(".").length === 3);
  assert.equal(ok.body.tenant, "default");
});

test("fase2: PIN antigo de 4 dígitos continua entrando", async () => {
  const { req, sqlite } = setup();
  const { hashPin } = await import("./core/cripto.ts");
  sqlite.prepare("INSERT INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES ('default', ?, 'segredo-antigo')").run(await hashPin("1234"));
  const ok = await req("/api/owner/login", { method: "POST", body: JSON.stringify({ pin: "1234" }) });
  assert.equal(ok.res.status, 200);
});

test("fase2: com PIN criado, rotas do dono sem token são 401; com token, 200", async () => {
  const { req } = setup();
  await req("/api/owner/setup", { method: "POST", body: JSON.stringify({ pin: "123456" }) }, SUPORTE);
  const semToken = await req("/api/owner/resumo", undefined, { authorization: "" });
  assert.equal(semToken.res.status, 401);
  const login = await req("/api/owner/login", { method: "POST", body: JSON.stringify({ pin: "123456" }) });
  const token = login.body.token as string;
  const comToken = await req("/api/owner/resumo", undefined, { authorization: `Bearer ${token}` });
  assert.equal(comToken.res.status, 200);
  const me = await req("/api/owner/me", undefined, { authorization: `Bearer ${token}` });
  assert.equal(me.res.status, 200);
  assert.equal(me.body.tenant, "default");
  assert.equal(me.body.iss, "facin");
  const tokenErrado = await req("/api/owner/resumo", undefined, { authorization: "Bearer token.invalido.aqui" });
  assert.equal(tokenErrado.res.status, 401);
  // Rotas públicas seguem abertas mesmo com PIN.
  const pub = await req("/api/public/servicos");
  assert.equal(pub.res.status, 200);
  const status = await req("/api/owner/status");
  assert.equal(status.body.hasPin, true);
});

test("fase2: configurações do salão — ler, salvar, validar horários", async () => {
  const { req } = setup();
  const get = await req("/api/settings");
  assert.equal(get.res.status, 200);
  assert.equal(get.body.antecedencia_minima_min, 60);
  assert.equal(get.body.horarios["0"].aberto, false);
  assert.equal(get.body.horarios["1"].inicio, "07:00");
  const bad = await req("/api/settings", {
    method: "PUT",
    body: JSON.stringify({ horarios: { "0": { aberto: true, inicio: "18:00", fim: "09:00" } } }),
  });
  assert.equal(bad.res.status, 400);
  const ok = await req("/api/settings", {
    method: "PUT",
    body: JSON.stringify({ nome: "Salão Beleza Luz", whatsapp: "(81) 99999-0000", retorno_dias: 21 }),
  });
  assert.equal(ok.res.status, 200);
  assert.equal(ok.body.settings.nome, "Salão Beleza Luz");
  assert.equal(ok.body.settings.retorno_dias, 21);
  const loja = await req("/api/public/loja");
  assert.equal(loja.body.nome, "Salão Beleza Luz");
});
