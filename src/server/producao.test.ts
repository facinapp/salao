import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { makeTestDb } from "./test-db.ts";

const ACCESS = {
  CF_ACCESS_TEAM_DOMAIN: "facin.cloudflareaccess.com",
  CF_ACCESS_AUD: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
};

function setup(envExtra: Record<string, unknown> = {}) {
  const { db, sqlite } = makeTestDb();
  const app = createApp();
  const env = { DB: db as never, ...envExtra };
  const req = async (path: string, init?: RequestInit, headers?: Record<string, string>) => {
    const res = await app.request(
      path,
      { ...init, headers: { "content-type": "application/json", ...(headers ?? {}) } },
      env,
    );
    const body = await res.json().catch(() => ({}));
    return { res, body: body as Record<string, any> };
  };
  return { req, sqlite };
}

async function criarConta(
  req: Awaited<ReturnType<typeof setup>>["req"],
  email: string,
  nome: string,
) {
  const cad = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({ email, senha: "senha123", nome_salao: nome }),
  });
  assert.equal(cad.res.status, 201, JSON.stringify(cad.body));
  return { token: cad.body.token as string, tenant: cad.body.tenant as string };
}

test("guarda: com Access ligado, token de conta e PIN abrem a rota do dono sem JWT do Access", async () => {
  const { req } = setup(ACCESS);
  const dona = await criarConta(req, "dona@salao.com", "Beleza Luz");
  const dela = { authorization: `Bearer ${dona.token}`, "x-facin-tenant": dona.tenant };

  const resumo = await req("/api/owner/resumo", undefined, dela);
  assert.equal(resumo.res.status, 200);

  const semToken = await req("/api/owner/resumo", undefined, { "x-facin-tenant": dona.tenant });
  assert.equal(semToken.res.status, 401);

  const outra = await criarConta(req, "outra@salao.com", "Outro Salao");
  const cruzado = await req("/api/owner/resumo", undefined, {
    authorization: `Bearer ${outra.token}`,
    "x-facin-tenant": dona.tenant,
  });
  assert.ok(cruzado.res.status === 401 || cruzado.res.status === 403);

  const setupPin = await req("/api/owner/setup", {
    method: "POST",
    body: JSON.stringify({ pin: "1234" }),
  }, { "x-facin-tenant": dona.tenant });
  assert.equal(setupPin.res.status, 200);
  const pin = await req("/api/owner/login", {
    method: "POST",
    body: JSON.stringify({ pin: "1234" }),
  }, { "x-facin-tenant": dona.tenant });
  assert.equal(pin.res.status, 200);
  const comPin = await req("/api/owner/resumo", undefined, {
    authorization: `Bearer ${pin.body.token}`,
    "x-facin-tenant": dona.tenant,
  });
  assert.equal(comPin.res.status, 200);

  const publica = await req("/api/public/servicos");
  assert.equal(publica.res.status, 200);
});

test("ajustes: nome vazio nasce de tenants.nome e grava em configuracoes", async () => {
  const { req, sqlite } = setup();
  const dona = await criarConta(req, "dona@beleza.com", "Salão Beleza Luz");
  const headers = { authorization: `Bearer ${dona.token}`, "x-facin-tenant": dona.tenant };

  const antes = await req("/api/settings", undefined, headers);
  assert.equal(antes.res.status, 200);
  assert.equal(antes.body.nome, "Salão Beleza Luz");
  const gravadoAntes = sqlite.prepare("SELECT nome FROM configuracoes WHERE tenant_id = ?").get(dona.tenant) as { nome: string } | undefined;
  assert.equal(gravadoAntes?.nome ?? "", "");

  const lojaAntes = await req(`/api/public/loja?tenant=${dona.tenant}`);
  assert.equal(lojaAntes.body.nome, "Salão Beleza Luz");
  assert.equal(lojaAntes.body.endereco, "");
  assert.equal(lojaAntes.body.whatsapp, "");

  const salvo = await req("/api/settings", {
    method: "PUT",
    body: JSON.stringify({ nome: "Salão Beleza Luz", whatsapp: "(81) 98888-0000", endereco: "Rua das Flores, 10" }),
  }, headers);
  assert.equal(salvo.res.status, 200);
  assert.equal(salvo.body.settings.nome, "Salão Beleza Luz");
  const linha = sqlite.prepare("SELECT nome, whatsapp, endereco FROM configuracoes WHERE tenant_id = ?").get(dona.tenant) as {
    nome: string; whatsapp: string; endereco: string;
  };
  assert.equal(linha.nome, "Salão Beleza Luz");
  assert.equal(linha.whatsapp, "(81) 98888-0000");

  sqlite.prepare("UPDATE tenants SET nome = ? WHERE tenant_id = ?").run("Nome Antigo", dona.tenant);
  const depois = await req("/api/settings", undefined, headers);
  assert.equal(depois.body.nome, "Salão Beleza Luz");
  const loja = await req(`/api/public/loja?tenant=${dona.tenant}`);
  assert.equal(loja.body.nome, "Salão Beleza Luz");
  assert.equal(loja.body.whatsapp, "(81) 98888-0000");
  assert.equal(loja.body.endereco, "Rua das Flores, 10");
  assert.equal(loja.body.horarios["1"].aberto, true);
});

test("conta: recuperação de senha pede o PIN e a senha nova entra", async () => {
  const { req } = setup(ACCESS);
  const dona = await criarConta(req, "dona@salao.com", "Beleza Luz");
  const tenantHeader = { "x-facin-tenant": dona.tenant };
  await req("/api/owner/setup", { method: "POST", body: JSON.stringify({ pin: "4321" }) }, tenantHeader);

  const pinErrado = await req("/api/auth/recuperar", {
    method: "POST",
    body: JSON.stringify({ email: "dona@salao.com", pin: "0000", senha: "nova123" }),
  });
  assert.equal(pinErrado.res.status, 401);

  const ok = await req("/api/auth/recuperar", {
    method: "POST",
    body: JSON.stringify({ email: "dona@salao.com", pin: "4321", senha: "nova123" }),
  });
  assert.equal(ok.res.status, 200);
  const antiga = await req("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "dona@salao.com", senha: "senha123" }),
  });
  assert.equal(antiga.res.status, 401);
  const nova = await req("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "dona@salao.com", senha: "nova123" }),
  });
  assert.equal(nova.res.status, 200);
  assert.equal(nova.body.tenant, dona.tenant);
});
