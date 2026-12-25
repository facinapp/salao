import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { makeTestDb } from "./test-db.ts";
import { comoDono } from "./test-helpers.ts";
import { bindDatabase } from "./db.ts";
import { mesSaoPaulo, registrarAgendamentoNaAgenda, estadoPlano, PLG } from "./lib/plg.ts";

function isoOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function nextWorkday(): string {
  const d = new Date();
  do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0);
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

function setup() {
  const { db, sqlite } = makeTestDb();
  bancoAtual = sqlite;
  const app = createApp();
  const env = { DB: db as never, FACIN_SUPORTE_TOKEN: "suporte-teste" };
  const req = async (path: string, init?: RequestInit, headers?: Record<string, string>) => {
    const res = await app.request(path, { ...init, headers: { "content-type": "application/json", ...(await comoDono(sqlite, path, headers ?? {})) } }, env);
    const body = await res.json().catch(() => ({}));
    return { res, body: body as Record<string, any> };
  };
  return { req, sqlite, db };
}

function marcar(date: string, hora: string, i: number) {
  return JSON.stringify({
    nome: `Cliente ${i}`,
    telefone: `(81) 98888-${String(1000 + i).slice(1)}`,
    servico_id: 1,
    profissional_id: 1,
    data: date,
    hora,
    termo_aceito: true,
  });
}

test("plg: mês de São Paulo vira à meia-noite local, não em UTC", () => {
  assert.equal(mesSaoPaulo(new Date("2026-03-01T02:30:00.000Z")), "2026-02");
  assert.equal(mesSaoPaulo(new Date("2026-03-01T03:00:00.000Z")), "2026-03");
});

test("plg: contador sobe só na agenda, uma vez, e o mês novo começa em zero", async () => {
  const { db } = setup();
  bindDatabase(db);
  const janeiro = new Date("2026-01-15T15:00:00.000Z");
  const fevereiro = new Date("2026-02-02T15:00:00.000Z");
  await registrarAgendamentoNaAgenda("salao-a", 10, janeiro);
  await registrarAgendamentoNaAgenda("salao-a", 10, janeiro);
  let estado = await estadoPlano("salao-a", janeiro);
  assert.equal(estado.usados, 1);
  await registrarAgendamentoNaAgenda("salao-a", 11, janeiro);
  estado = await estadoPlano("salao-a", janeiro);
  assert.equal(estado.usados, 2);
  estado = await estadoPlano("salao-a", fevereiro);
  assert.equal(estado.usados, 0);
  const outro = await estadoPlano("salao-b", janeiro);
  assert.equal(outro.usados, 0);
  assert.equal(outro.bloqueiaNovo, false);
});

test("plg: lista de espera não conta; promoção no pago conta uma vez; grátis não promove", async () => {
  const { req, sqlite } = setup();
  const date = nextWorkday();
  const primeira = await req("/api/public/agendamentos", { method: "POST", body: marcar(date, "08:00", 1) });
  assert.equal(primeira.res.status, 201);
  assert.equal(primeira.body.lista_espera, false);
  const segunda = await req("/api/public/agendamentos", { method: "POST", body: marcar(date, "08:00", 2) });
  assert.equal(segunda.res.status, 201);
  assert.equal(segunda.body.lista_espera, true);
  const plano = await req("/api/owner/plano");
  assert.equal(plano.body.usados, 1);
  assert.equal(plano.body.mostrarMarca, true);

  const cancel = await req(`/api/public/agendamentos/${primeira.body.identifier}/cancelar`, {
    method: "POST",
    body: JSON.stringify({ telefone: "(81) 98888-001" }),
  });
  assert.equal(cancel.res.status, 200);
  const parada = await req(`/api/owner/agendamentos?data=${date}`);
  const espera = parada.body.agendamentos.find((b: { identifier: string }) => b.identifier === segunda.body.identifier);
  assert.equal(espera.status, "lista_espera");
  const ainda = await req("/api/owner/plano");
  assert.equal(ainda.body.usados, 1);

  const pago = await req("/api/suporte/plano?tenant=default", { method: "POST", body: JSON.stringify({ plano: "pago" }) }, SUPORTE);
  assert.equal(pago.res.status, 200);
  assert.equal(pago.body.mostrarMarca, false);
  const ocupa = await req("/api/public/agendamentos", { method: "POST", body: marcar(date, "08:00", 3) });
  assert.equal(ocupa.res.status, 201);
  assert.equal(ocupa.body.lista_espera, false);
  await req(`/api/owner/agendamentos/${agd(ocupa.body.identifier).id}/status`, {
    method: "PATCH",
    body: JSON.stringify({ status: "cancelado" }),
  });
  const depois = await req(`/api/owner/agendamentos?data=${date}`);
  const promovida = depois.body.agendamentos.find((b: { identifier: string }) => b.identifier === segunda.body.identifier);
  assert.equal(promovida.status, "agendado");
  const contado = await req("/api/owner/plano");
  assert.equal(contado.body.plano, "pago");
  assert.equal(contado.body.usados, 3);
  const mes = mesSaoPaulo();
  const itens = sqlite.prepare("SELECT COUNT(*) as n FROM uso_mensal_item WHERE tenant_id = ? AND mes = ?").get("default", mes) as { n: number };
  assert.equal(itens.n, 3);
  const loja = await req("/api/public/loja");
  assert.equal(loja.body.mostrar_marca, false);
});

test("plg: teto abre 72h sem bloquear; depois bloqueia só horário novo; pago não bloqueia; outro tenant segue livre", async () => {
  const { req, sqlite } = setup();
  const date = nextWorkday();
  const mes = mesSaoPaulo();
  const primeiro = await req("/api/public/agendamentos", { method: "POST", body: marcar(date, "08:00", 1) });
  assert.equal(primeiro.res.status, 201);
  sqlite.prepare("UPDATE uso_mensal SET agendamentos = ? WHERE tenant_id = 'default' AND mes = ?").run(PLG.tetoAgendamentosGratis - 1, mes);

  const noTeto = await req("/api/public/agendamentos", { method: "POST", body: marcar(date, "09:00", 2) });
  assert.equal(noTeto.res.status, 201, JSON.stringify(noTeto.body));
  const aberto = await req("/api/owner/plano");
  assert.equal(aberto.body.usados, PLG.tetoAgendamentosGratis);
  assert.equal(aberto.body.emCarencia, true);
  assert.equal(aberto.body.bloqueiaNovo, false);
  assert.ok(typeof aberto.body.aviso === "string" && aberto.body.aviso.includes("72") === false);
  assert.match(aberto.body.aviso, /ainda dá para marcar/);
  const limite = Date.parse(aberto.body.carenciaAte);
  assert.ok(limite - Date.now() > 71 * 60 * 60 * 1000);
  assert.ok(limite - Date.now() < 73 * 60 * 60 * 1000);

  const durante = await req("/api/public/agendamentos", { method: "POST", body: marcar(date, "10:00", 3) });
  assert.equal(durante.res.status, 201);

  sqlite.prepare("UPDATE tenant_plano SET carencia_ate = ? WHERE tenant_id = 'default'").run(new Date(Date.now() - 1000).toISOString());
  const bloqueado = await req("/api/public/agendamentos", { method: "POST", body: marcar(date, "11:00", 4) });
  assert.equal(bloqueado.res.status, 400);
  assert.match(bloqueado.body.error, /30 agendamentos/);
  assert.equal(/trial|dashboard|onboarding/i.test(bloqueado.body.error), false);

  const leitura = await req("/api/owner/agendamentos");
  assert.equal(leitura.res.status, 200);
  assert.ok(leitura.body.agendamentos.length >= 1);
  const id = agd(primeiro.body.identifier).id as number;
  const confirma = await req(`/api/owner/agendamentos/${id}/status`, {
    method: "PATCH",
    body: JSON.stringify({ status: "confirmado" }),
  });
  assert.equal(confirma.res.status, 200);
  const conclui = await req(`/api/owner/agendamentos/${id}/status`, {
    method: "PATCH",
    body: JSON.stringify({ status: "concluido", forma_pagamento: "pix" }),
  });
  assert.equal(conclui.res.status, 200);
  const caixa = await req(`/api/owner/caixa?data=${date}`);
  assert.equal(caixa.res.status, 200);
  const depois = await req("/api/owner/plano");
  assert.equal(depois.body.usados, PLG.tetoAgendamentosGratis + 1);

  const outro = await req("/api/owner/plano", undefined, { "x-facin-tenant": "outro-salao" });
  assert.equal(outro.body.usados, 0);
  assert.equal(outro.body.bloqueiaNovo, false);
  assert.equal(outro.body.plano, "gratis");

  const pago = await req("/api/suporte/plano?tenant=default", { method: "POST", body: JSON.stringify({ plano: "pago", usuarios_extras: 2, unidades_extras: 1 }) }, SUPORTE);
  assert.equal(pago.body.plano, "pago");
  assert.equal(pago.body.teto, null);
  assert.equal(pago.body.bloqueiaNovo, false);
  assert.equal(pago.body.usuariosExtras, 2);
  assert.equal(pago.body.unidadesExtras, 1);
  assert.equal(pago.body.propostas.cobrancaAtiva, false);
  const acima = await req("/api/public/agendamentos", { method: "POST", body: marcar(date, "11:00", 4) });
  assert.equal(acima.res.status, 201);

  const relGratis = await req("/api/owner/relatorio?de=" + date + "&ate=" + date, undefined, { "x-facin-tenant": "outro-salao" });
  assert.equal(relGratis.res.status, 403);
  const relPago = await req(`/api/owner/relatorio?de=${date}&ate=${date}`);
  assert.equal(relPago.res.status, 200);
  assert.equal(relPago.body.disponivel, true);
  const periodo = await req(`/api/owner/caixa?de=${date}&ate=${date}`);
  assert.equal(periodo.res.status, 200);
  const venda = await req(`/api/owner/agendamentos/${agd(acima.body.identifier).id}/produtos`, {
    method: "POST",
    body: JSON.stringify({ produto_id: 1, quantidade: 1, forma_pagamento: "pix" }),
  }, { "x-facin-tenant": "outro-salao" });
  assert.equal(venda.res.status, 403);
});
