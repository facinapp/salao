import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { makeTestDb } from "./test-db.ts";
import { comoDono } from "./test-helpers.ts";

function isoOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Próximo dia útil (seg–sáb) a partir de amanhã. */
function nextWorkday(): string {
  const d = new Date();
  do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0);
  return isoOf(d);
}

/** Próximo dia de semana (seg–sex), quando o salão abre às 07:00. */
function nextWeekday(): string {
  const d = new Date();
  do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6);
  return isoOf(d);
}

/** Próximo domingo. */
function nextSunday(): string {
  const d = new Date();
  do { d.setDate(d.getDate() + 1); } while (d.getDay() !== 0);
  return isoOf(d);
}

/** O plano pago vem do suporte (ou do thelinkpays), nunca do dono. */
const SUPORTE = { "x-facin-suporte": "suporte-teste" };


// A resposta pública traz só o mínimo do agendamento (sem id interno nem
// cliente): os testes leem o id direto no banco.
let bancoAtual: { prepare(sql: string): { get(...p: unknown[]): unknown } } | null = null;
function agd(identifier: string): { id: number; cliente_id: number } {
  return bancoAtual!.prepare("SELECT id, cliente_id FROM agendamentos WHERE identifier = ?").get(identifier) as { id: number; cliente_id: number };
}

function setup(envExtra: Record<string, unknown> = {}) {
  const { db, sqlite } = makeTestDb();
  bancoAtual = sqlite;
  const app = createApp();
  const env = { DB: db as never, FACIN_SUPORTE_TOKEN: "suporte-teste", ...envExtra };
  const req = async (path: string, init?: RequestInit, headers?: Record<string, string>) => {
    const res = await app.request(path, { ...init, headers: { "content-type": "application/json", ...(await comoDono(sqlite, path, headers ?? {})) } }, env);
    const body = await res.json().catch(() => ({}));
    return { res, body: body as Record<string, any> };
  };
  return { app, env, req };
}

const BOOKING = (over: Record<string, unknown> = {}) => JSON.stringify({
  nome: "Teste Cliente", telefone: "(81) 99999-8888",
  servico_id: 1, profissional_id: 1, data: nextWorkday(), hora: "08:00",
  termo_aceito: true, ...over,
});

test("API: seed do piloto carrega serviços, profissionais, produtos e pacotes", async () => {
  const { req } = setup();
  const { res, body } = await req("/api/public/servicos");
  assert.equal(res.status, 200);
  assert.equal(body.servicos.length, 7);
  const corte = body.servicos.find((a: any) => a.name === "Corte feminino");
  assert.equal(corte.price, 80);
  assert.equal(corte.capacidade, 1);
  const prof = await req("/api/public/profissionais");
  assert.equal(prof.body.profissionais.length, 4);
  assert.ok(prof.body.profissionais.some((p: any) => p.name === "Mariana Alves"));
  const pacotes = await req("/api/public/pacotes");
  assert.equal(pacotes.body.pacotes.length, 4);
  assert.equal(pacotes.body.pacotes[0].nome, "Pacote manicure 4x");
  const loja = await req("/api/public/loja");
  assert.equal(loja.body.pix.configurado, false);
});

test("API: agendamento público cria AGD-N com termo e código", async () => {
  const { req } = setup();
  const { res, body } = await req("/api/public/agendamentos", { method: "POST", body: BOOKING() });
  assert.equal(res.status, 201);
  // Número sequencial + final aleatório (30 bits): o código não é adivinhável.
  assert.match(body.identifier, /^AGD-1-[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(body.booking.status, "agendado");
  assert.equal(body.total, 80);
  assert.equal(body.booking.start_time, "08:00");
  assert.equal(body.booking.end_time, "09:00");
  assert.equal(body.sinal_valor, 0);
  assert.equal(body.pix_payload, "");
  assert.equal(body.credito_origem, "avulso");
  const meus = await req(`/api/public/meus-agendamentos?telefone=(81) 99999-8888&codigo=${body.identifier}`);
  assert.equal(meus.body.agendamentos.length, 1);
  assert.equal(meus.body.agendamentos[0].identifier, body.identifier);
});

test("API: agendamento rejeita telefone sem DDD, termo não aceito e domingo fechado", async () => {
  const { req } = setup();
  const noDdd = await req("/api/public/agendamentos", { method: "POST", body: BOOKING({ telefone: "99999-8888" }) });
  assert.equal(noDdd.res.status, 400);
  const noTermo = await req("/api/public/agendamentos", { method: "POST", body: BOOKING({ termo_aceito: false }) });
  assert.equal(noTermo.res.status, 400);
  const domingo = await req("/api/public/agendamentos", { method: "POST", body: BOOKING({ data: nextSunday() }) });
  assert.equal(domingo.res.status, 400);
  assert.ok(String(domingo.body.error).includes("não abre"));
  const noServico = await req("/api/public/agendamentos", { method: "POST", body: BOOKING({ servico_id: 99 }) });
  assert.equal(noServico.res.status, 400);
});

test("API: disponibilidade lista horários com vagas; domingo vem vazio", async () => {
  const { req } = setup();
  const date = nextWeekday();
  const { res, body } = await req(`/api/public/disponibilidade?servico_id=1&profissional_id=1&data=${date}`);
  assert.equal(res.status, 200);
  assert.ok(body.horarios.some((h: any) => h.hora === "08:00"));
  assert.ok(body.horarios.some((h: any) => h.hora === "07:00"));
  assert.equal(body.horarios.find((h: any) => h.hora === "08:00").vagas_restantes, 1);
  assert.ok(!body.horarios.some((h: any) => h.hora === "20:30"));
  const sunday = await req(`/api/public/disponibilidade?servico_id=1&profissional_id=1&data=${nextSunday()}`);
  assert.deepEqual(sunday.body.horarios, []);
});

test("API: capacidade da cadeira — 2ª reserva cai na lista de espera; cancelar promove", async () => {
  const { req } = setup();
  const pago = await req("/api/suporte/plano?tenant=default", { method: "POST", body: JSON.stringify({ plano: "pago" }) }, SUPORTE);
  assert.equal(pago.res.status, 200);
  const date = nextWorkday();
  const payload = (i: number) => JSON.stringify({
    nome: `Cliente ${i}`, telefone: `(81) 99999-00${String(i).padStart(2, "0")}`,
    servico_id: 2, profissional_id: 1, data: date, hora: "08:00", termo_aceito: true,
  });
  const primeira = await req("/api/public/agendamentos", { method: "POST", body: payload(1) });
  assert.equal(primeira.res.status, 201);
  assert.equal(primeira.body.lista_espera, false);
  const segunda = await req("/api/public/agendamentos", { method: "POST", body: payload(2) });
  assert.equal(segunda.res.status, 201);
  assert.equal(segunda.body.lista_espera, true);
  assert.match(segunda.body.identifier, /^AGD-2-/);
  const cancel = await req(`/api/public/agendamentos/${primeira.body.identifier}/cancelar`, {
    method: "POST", body: JSON.stringify({ telefone: "(81) 99999-0001" }),
  });
  assert.equal(cancel.res.status, 200);
  const lista = await req(`/api/owner/agendamentos?data=${date}`);
  const promovida = lista.body.agendamentos.find((b: any) => b.identifier === segunda.body.identifier);
  assert.equal(promovida.status, "agendado");
  const cancelada = lista.body.agendamentos.find((b: any) => b.identifier === primeira.body.identifier);
  assert.equal(cancelada.status, "cancelado");
});

test("API: filtro por tenant_id isola os dados", async () => {
  const { req } = setup();
  const created = await req("/api/public/agendamentos", { method: "POST", body: BOOKING() });
  assert.equal(created.res.status, 201);
  const mine = await req("/api/owner/agendamentos");
  assert.equal(mine.body.agendamentos.length, 1);
  const other = await req("/api/owner/agendamentos", undefined, { "x-facin-tenant": "outro-salao" });
  assert.equal(other.body.agendamentos.length, 0);
  const svc = await req("/api/owner/servicos", {
    method: "POST",
    body: JSON.stringify({ name: "Serviço da outra", duration: 30, price: 10, capacidade: 1 }),
  }, { "x-facin-tenant": "outro-salao" });
  assert.equal(svc.res.status, 201);
  const mineServicos = await req("/api/public/servicos");
  assert.ok(!mineServicos.body.servicos.some((a: any) => a.name === "Serviço da outra"));
});

test("API: transições de status e conclusão com comissão travada", async () => {
  const { req } = setup();
  const created = await req("/api/public/agendamentos", { method: "POST", body: BOOKING() });
  const id = agd(created.body.identifier).id as number;
  const skip = await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "concluido", forma_pagamento: "pix" }) });
  assert.equal(skip.res.status, 400);
  const confirm = await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "confirmado" }) });
  assert.equal(confirm.res.status, 200);
  const noPay = await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "concluido" }) });
  assert.equal(noPay.res.status, 400);
  const done = await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "concluido", forma_pagamento: "pix" }) });
  assert.equal(done.res.status, 200);
  assert.equal(done.body.booking.status, "concluido");
  // Mariana tem 30% de comissão sobre R$ 80 = R$ 24.
  assert.equal(done.body.booking.comissao_valor, 24);
  assert.equal(done.body.booking.forma_pagamento, "pix");
  const back = await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "confirmado" }) });
  assert.equal(back.res.status, 400);
});

test("API: venda de produto baixa o estoque, nunca negativo", async () => {
  const { req } = setup();
  const pago = await req("/api/suporte/plano?tenant=default", { method: "POST", body: JSON.stringify({ plano: "pago" }) }, SUPORTE);
  assert.equal(pago.res.status, 200);
  const created = await req("/api/public/agendamentos", { method: "POST", body: BOOKING() });
  const id = agd(created.body.identifier).id as number;
  const tooMuch = await req(`/api/owner/agendamentos/${id}/produtos`, { method: "POST", body: JSON.stringify({ produto_id: 1, quantidade: 13, forma_pagamento: "pix" }) });
  assert.equal(tooMuch.res.status, 409);
  const ok = await req(`/api/owner/agendamentos/${id}/produtos`, { method: "POST", body: JSON.stringify({ produto_id: 1, quantidade: 2, forma_pagamento: "pix" }) });
  assert.equal(ok.res.status, 201);
  const produtos = await req("/api/owner/produtos");
  assert.equal(produtos.body.produtos.find((p: any) => p.id === 1).stock, 10);
  const detalhe = await req(`/api/owner/agendamentos/${id}`);
  assert.equal(detalhe.body.produtos.length, 1);
  assert.equal(detalhe.body.produtos[0].quantidade, 2);
});

test("API: caixa do dia soma serviços concluídos por forma de pagamento", async () => {
  const { req } = setup();
  const date = nextWorkday();
  const created = await req("/api/public/agendamentos", { method: "POST", body: BOOKING({ data: date }) });
  const id = agd(created.body.identifier).id as number;
  await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "confirmado" }) });
  const before = await req(`/api/owner/caixa?data=${date}`);
  assert.equal(before.body.total, 0);
  await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "concluido", forma_pagamento: "pix" }) });
  const after = await req(`/api/owner/caixa?data=${date}`);
  assert.equal(after.body.total, 80);
  assert.equal(after.body.por_forma.pix, 80);
  assert.equal(after.body.comissao_por_profissional[0].comissao, 24);
  assert.equal(after.body.comissao_por_profissional[0].profissional_name, "Mariana Alves");
  const resumo = await req(`/api/owner/resumo?data=${date}`);
  assert.equal(resumo.body.total, 1);
  assert.equal(resumo.body.receita, 80);
});

test("API: privacidade e health respondem", async () => {
  const { req } = setup();
  const { res, body } = await req("/api/health");
  assert.equal(res.status, 200);
  assert.equal(body.app, "facin-salao");
  const priv = await req("/privacidade");
  assert.equal(priv.res.status, 200);
});

test("guarda: sem token, /api/owner/* é 401 mesmo sem PIN criado; rotas públicas seguem 200", async () => {
  const { req } = setup();
  const semToken = { authorization: "" };
  const resumo = await req("/api/owner/resumo", undefined, semToken);
  assert.equal(resumo.res.status, 401);
  const caixa = await req("/api/owner/caixa", undefined, semToken);
  assert.equal(caixa.res.status, 401);
  const ajustes = await req("/api/settings", undefined, semToken);
  assert.equal(ajustes.res.status, 401);
  const pub = await req("/api/public/servicos");
  assert.equal(pub.res.status, 200);
  assert.equal(pub.body.servicos.length, 7);
  const health = await req("/api/health");
  assert.equal(health.res.status, 200);
});

test("guarda: com o token do dono, as rotas do dono respondem 200", async () => {
  const { req } = setup();
  const resumo = await req("/api/owner/resumo");
  assert.equal(resumo.res.status, 200);
  const produtos = await req("/api/owner/produtos");
  assert.equal(produtos.res.status, 200);
});
