import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { makeTestDb } from "./test-db.ts";
import { comoDono } from "./test-helpers.ts";

function setup() {
  const { db, sqlite } = makeTestDb();
  const app = createApp();
  const env = { DB: db as never };
  const req = async (path: string, init?: RequestInit, headers?: Record<string, string>) => {
    const res = await app.request(path, { ...init, headers: { "content-type": "application/json", ...(await comoDono(sqlite, path, headers ?? {})) } }, env);
    const body = await res.json().catch(() => ({}));
    return { res, body: body as Record<string, any> };
  };
  return { req };
}

test("mensagens: criar mensagem gera envios para todos os clientes, com {nome} renderizado", async () => {
  const { req } = setup();
  const empty = await req("/api/mensagens");
  assert.equal(empty.body.mensagens.length, 0);
  const created = await req("/api/mensagens", {
    method: "POST",
    body: JSON.stringify({ titulo: "Horário extra", mensagem: "Oi, {nome}! Abrimos vaga sábado às 09:00." }),
  });
  assert.equal(created.res.status, 201);
  assert.equal(created.body.envios, 4);
  const list = await req("/api/mensagens");
  assert.equal(list.body.mensagens.length, 1);
  assert.equal(list.body.mensagens[0].titulo, "Horário extra");
  const detail = await req(`/api/mensagens/${created.body.id}`);
  assert.equal(detail.body.envios.length, 4);
  const ana = detail.body.envios.find((e: any) => e.cliente_name === "Ana Souza");
  assert.ok(ana.mensagem.startsWith("Oi, Ana!"));
  assert.ok(ana.whatsapp_link.startsWith("https://wa.me/5581999112233"));
  const marcado = await req(`/api/mensagens/${created.body.id}/envios/${ana.id}/enviado`, { method: "POST" });
  assert.equal(marcado.res.status, 200);
  const detail2 = await req(`/api/mensagens/${created.body.id}`);
  assert.equal(detail2.body.envios.find((e: any) => e.id === ana.id).status, "enviado");
  const del = await req(`/api/mensagens/${created.body.id}`, { method: "DELETE" });
  assert.equal(del.res.status, 200);
  const list2 = await req("/api/mensagens");
  assert.equal(list2.body.mensagens.length, 0);
});

test("mensagens: validação — título e texto obrigatórios", async () => {
  const { req } = setup();
  const noTitle = await req("/api/mensagens", { method: "POST", body: JSON.stringify({ mensagem: "Oi" }) });
  assert.equal(noTitle.res.status, 400);
  const noText = await req("/api/mensagens", { method: "POST", body: JSON.stringify({ titulo: "Oi" }) });
  assert.equal(noText.res.status, 400);
  const notFound = await req("/api/mensagens/999");
  assert.equal(notFound.res.status, 404);
});
