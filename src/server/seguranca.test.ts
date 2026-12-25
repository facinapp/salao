import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { makeTestDb } from "./test-db.ts";

// Proteções antes da venda no thelinkpays: um estranho que se cadastra nunca
// alcança os dados de outro salão. Aqui o pedido vai SEM o token automático
// dos outros testes: cada chamada leva só o que o teste passa.

function proximoDiaUtil(dias = 1): string {
  const d = new Date();
  d.setDate(d.getDate() + dias);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Banco com atraso aleatório em cada instrução, como o D1 de verdade (rede):
 * pedidos em paralelo se intercalam entre a conferência e a gravação, e as
 * corridas aparecem no teste.
 */
function comLatencia(db: ReturnType<typeof makeTestDb>["db"]): ReturnType<typeof makeTestDb>["db"] {
  const espera = () => new Promise((r) => setTimeout(r, Math.random() * 4));
  return {
    async all(sql, params) { await espera(); return db.all(sql, params); },
    async get(sql, params) { await espera(); return db.get(sql, params); },
    async run(sql, params) { await espera(); return db.run(sql, params); },
    async exec(sql) { return db.exec(sql); },
  } as typeof db;
}

function setup(envExtra: Record<string, unknown> = {}, latencia = false) {
  const { db: dbBase, sqlite } = makeTestDb();
  const db = latencia ? comLatencia(dbBase) : dbBase;
  const app = createApp();
  const env = { DB: db as never, FACIN_SUPORTE_TOKEN: "suporte-teste", ...envExtra };
  const req = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, env);
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  return { req, sqlite };
}

/** O primeiro PIN do piloto só nasce pelo suporte. */
const SUPORTE = { "x-facin-suporte": "suporte-teste" };

let contas = 0;
async function criarSalao(req: ReturnType<typeof setup>["req"], nome: string) {
  const n = ++contas;
  const r = await req("POST", "/api/auth/cadastro", {
    email: `dona${n}@salao.com`, senha: "senha123", nome_salao: nome,
  }, { "cf-connecting-ip": `198.51.100.${n}` });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const tenant = r.body.tenant as string;
  return { tenant, email: `dona${n}@salao.com`, auth: { authorization: `Bearer ${r.body.token}`, "x-facin-tenant": tenant } };
}

async function primeiros(req: ReturnType<typeof setup>["req"], tenant: string) {
  const s = await req("GET", `/api/public/servicos?tenant=${tenant}`);
  const p = await req("GET", `/api/public/profissionais?tenant=${tenant}`);
  return { servico: s.body.servicos[0].id as number, profissional: p.body.profissionais[0].id as number };
}

function jwtSemAssinatura(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "none", typ: "JWT" })}.${b64(payload)}.`;
}

test("google: token forjado com o e-mail da dona não entra; sem GOOGLE_CLIENT_ID, 503", async (t) => {
  const original = globalThis.fetch;
  // O Google recusa o token forjado (tokeninfo responde 400).
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: "invalid_token" }), { status: 400 })) as typeof fetch;
  t.after(() => { globalThis.fetch = original; });
  const forjado = jwtSemAssinatura({ sub: "x", email: "dona1@salao.com", email_verified: true });

  const desligado = setup();
  const semId = await desligado.req("POST", "/api/auth/google", { id_token: forjado });
  assert.equal(semId.status, 503);

  const { req } = setup({ GOOGLE_CLIENT_ID: "cliente.apps.googleusercontent.com" });
  const vitima = await criarSalao(req, "Salão da Vítima");
  const r = await req("POST", "/api/auth/google", { id_token: jwtSemAssinatura({ sub: "x", email: vitima.email }) });
  assert.equal(r.status, 401);
  assert.equal(r.body.token, undefined);
});

test("setup: PIN de outro salão dá 404; salão cadastrado sem token não ganha PIN", async () => {
  const { req, sqlite } = setup();
  const naoExiste = await req("POST", "/api/owner/setup", { pin: "1234" }, { "x-facin-tenant": "salao-alheio" });
  assert.equal(naoExiste.status, 404);
  const vitima = await criarSalao(req, "Salão Alvo");
  const ataque = await req("POST", "/api/owner/setup", { pin: "123456" }, { "x-facin-tenant": vitima.tenant });
  assert.equal(ataque.status, 404);
  // Nem com o segredo do suporte: o setup sem token só cria o PIN do piloto.
  const peloSuporte = await req("POST", "/api/owner/setup", { pin: "123456" }, { ...SUPORTE, "x-facin-tenant": vitima.tenant });
  assert.equal(peloSuporte.status, 404);
  const row = sqlite.prepare("SELECT pin_hash FROM owner_auth WHERE tenant_id = ?").get(vitima.tenant) as { pin_hash: string };
  assert.equal(row.pin_hash, "", "o PIN do salão foi sobrescrito sem login");
  const login = await req("POST", "/api/owner/login", { pin: "123456" }, { "x-facin-tenant": vitima.tenant });
  assert.equal(login.status, 401);
  // Com o piloto já tendo dono, o `default` também não cria PIN sem token.
  const piloto = await req("POST", "/api/owner/setup", { pin: "123456" });
  assert.equal(piloto.status, 404);
});

test("guarda: sem token é 401 mesmo sem PIN; token de outro salão também", async () => {
  const { req } = setup();
  const semNada = await req("GET", "/api/owner/resumo");
  assert.equal(semNada.status, 401);
  const a = await criarSalao(req, "Salão A");
  const b = await criarSalao(req, "Salão B");
  assert.equal((await req("GET", "/api/owner/clientes", undefined, { "x-facin-tenant": a.tenant })).status, 401);
  assert.equal((await req("GET", "/api/settings", undefined, { "x-facin-tenant": a.tenant })).status, 401);
  const cruzado = await req("GET", "/api/owner/clientes", undefined, { authorization: b.auth.authorization, "x-facin-tenant": a.tenant });
  assert.equal(cruzado.status, 401);
  assert.equal((await req("GET", "/api/owner/clientes", undefined, a.auth)).status, 200);
});

test("limite: 30 PINs errados em paralelo — no máximo 5 chegam a ser conferidos", async () => {
  const { req } = setup();
  assert.equal((await req("POST", "/api/owner/setup", { pin: "246813" }, SUPORTE)).status, 200);
  const rajada = await Promise.all(Array.from({ length: 30 }, (_, i) =>
    req("POST", "/api/owner/login", { pin: String(1000 + i) }, { "cf-connecting-ip": `203.0.113.${100 + (i % 3)}` })));
  const conferidos = rajada.filter((r) => r.status !== 429).length;
  assert.ok(conferidos <= 5, `${conferidos} PINs conferidos`);
  // O mesmo PIN também conta em /api/auth/recuperar (mesma chave pin:<tenant>).
  assert.equal((await req("POST", "/api/owner/login", { pin: "246813" })).status, 429);
});

test("limite: 5 PINs errados bloqueiam o 6º, até o certo; senha e cadastro também", async () => {
  const { req } = setup();
  assert.equal((await req("POST", "/api/owner/setup", { pin: "246813" }, SUPORTE)).status, 200);
  for (let i = 0; i < 5; i++) {
    const r = await req("POST", "/api/owner/login", { pin: "1111" }, { "cf-connecting-ip": "203.0.113.9" });
    assert.equal(r.status, 401);
  }
  const bloqueado = await req("POST", "/api/owner/login", { pin: "246813" }, { "cf-connecting-ip": "203.0.113.10" });
  assert.equal(bloqueado.status, 429);
  assert.match(String(bloqueado.body.error), /tentativas|minuto/i);

  const loja = await criarSalao(req, "Salão Senha");
  for (let i = 0; i < 5; i++) {
    assert.equal((await req("POST", "/api/auth/login", { email: loja.email, senha: "errada99" })).status, 401);
  }
  assert.equal((await req("POST", "/api/auth/login", { email: loja.email, senha: "senha123" })).status, 429);

  for (let i = 0; i < 5; i++) {
    const r = await req("POST", "/api/auth/cadastro", { email: `spam${i}@x.com`, senha: "senha123", nome_salao: `Spam ${i}` }, { "cf-connecting-ip": "203.0.113.50" });
    assert.equal(r.status, 201);
  }
  const sexto = await req("POST", "/api/auth/cadastro", { email: "spam9@x.com", senha: "senha123", nome_salao: "Spam 9" }, { "cf-connecting-ip": "203.0.113.50" });
  assert.equal(sexto.status, 429);
});

test("isolamento: remarcar com profissional de outro salão é recusado e nomes alheios não vazam", async () => {
  const { req, sqlite } = setup();
  const a = await criarSalao(req, "Salão Isola A");
  const b = await criarSalao(req, "Salão Isola B");
  const doA = await primeiros(req, a.tenant);
  const doB = await primeiros(req, b.tenant);
  sqlite.prepare("UPDATE profissionais SET name = 'Profissional Secreta' WHERE id = ?").run(doB.profissional);
  const data = proximoDiaUtil();
  const marcado = await req("POST", `/api/public/agendamentos?tenant=${a.tenant}`, {
    nome: "Cliente A", telefone: "(81) 99999-1000", servico_id: doA.servico, profissional_id: doA.profissional,
    data, hora: "08:00", termo_aceito: true,
  });
  assert.equal(marcado.status, 201, JSON.stringify(marcado.body));
  const remarcar = await req("POST", `/api/public/agendamentos/${marcado.body.identifier}/remarcar?tenant=${a.tenant}`, {
    telefone: "(81) 99999-1000", data, hora: "10:00", profissional_id: doB.profissional,
  });
  assert.equal(remarcar.status, 400);
  const salvo = sqlite.prepare("SELECT profissional_id FROM agendamentos WHERE identifier = ?").get(marcado.body.identifier) as { profissional_id: number };
  assert.equal(salvo.profissional_id, doA.profissional);

  // Uma linha antiga que aponte para o profissional de B não mostra o nome dele no painel de A.
  sqlite.prepare("UPDATE agendamentos SET profissional_id = ? WHERE identifier = ?").run(doB.profissional, marcado.body.identifier);
  const lista = await req("GET", "/api/owner/agendamentos", undefined, a.auth);
  assert.equal(lista.status, 200);
  assert.ok(!JSON.stringify(lista.body).includes("Profissional Secreta"), "nome do profissional de outro salão vazou");
});

test("público: só o telefone não lista, não cancela nem remarca; com código, só o mínimo", async () => {
  const { req, sqlite } = setup();
  const loja = await criarSalao(req, "Salão Privado");
  const { servico, profissional } = await primeiros(req, loja.tenant);
  const r = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Maria Sigilo", telefone: "(81) 98888-7777", servico_id: servico, profissional_id: profissional,
    data: proximoDiaUtil(), hora: "09:00", termo_aceito: true, observacoes: "alergia a amônia",
  });
  assert.equal(r.status, 201);
  const codigo = r.body.identifier as string;
  const ip = { "cf-connecting-ip": "192.0.2.77" };
  // Só o telefone: nada.
  const soTelefone = await req("GET", `/api/public/meus-agendamentos?telefone=81988887777&tenant=${loja.tenant}`, undefined, ip);
  assert.equal(soTelefone.status, 400);
  assert.ok(!JSON.stringify(soTelefone.body).includes(codigo), "o código vazou só com o telefone");
  // Código errado + telefone certo: não acha, não cancela.
  const outro = `${codigo.slice(0, -6)}${codigo.endsWith("AAAAAA") ? "BBBBBB" : "AAAAAA"}`;
  assert.equal((await req("POST", `/api/public/agendamentos/${outro}/cancelar?tenant=${loja.tenant}`, { telefone: "81988887777" }, ip)).status, 404);
  // Código certo + telefone errado: também não.
  assert.equal((await req("POST", `/api/public/agendamentos/${codigo}/cancelar?tenant=${loja.tenant}`, { telefone: "81911112222" }, ip)).status, 404);
  // Código + telefone: só data, hora, serviço, profissional e status.
  const meus = await req("GET", `/api/public/meus-agendamentos?telefone=81988887777&codigo=${codigo}&tenant=${loja.tenant}`, undefined, ip);
  assert.equal(meus.status, 200);
  assert.equal(meus.body.agendamentos.length, 1);
  const remarcar = await req("POST", `/api/public/agendamentos/${codigo}/remarcar?tenant=${loja.tenant}`, {
    telefone: "81988887777", data: proximoDiaUtil(), hora: "11:00",
  }, ip);
  assert.equal(remarcar.status, 200, JSON.stringify(remarcar.body));
  for (const resposta of [meus.body, remarcar.body, r.body.booking]) {
    const texto = JSON.stringify(resposta);
    for (const proibido of ["alergia", "Maria Sigilo", "81988887777", "observacoes", "sinal_pix", "total", "cliente"]) {
      assert.ok(!texto.includes(proibido), `vazou ${proibido}: ${texto}`);
    }
  }
  // Remarcar para o passado é recusado.
  const passado = await req("POST", `/api/public/agendamentos/${codigo}/remarcar?tenant=${loja.tenant}`, {
    telefone: "81988887777", data: "2020-01-06", hora: "09:00",
  }, ip);
  assert.equal(passado.status, 400);
  const salvo = sqlite.prepare("SELECT status FROM agendamentos WHERE identifier = ?").get(codigo) as { status: string };
  assert.equal(salvo.status, "agendado");
});

test("público: consulta por código tem limite por IP (chutar códigos para um telefone)", async () => {
  const { req } = setup();
  const loja = await criarSalao(req, "Salão Chute");
  const ip = { "cf-connecting-ip": "192.0.2.88" };
  const status: number[] = [];
  for (let i = 1; i <= 22; i++) {
    status.push((await req("POST", `/api/public/agendamentos/AGD-${i}-ABCDEF/cancelar?tenant=${loja.tenant}`, { telefone: "81988887777" }, ip)).status);
  }
  // LIMITE_CONSULTA: 20 em 15 min por IP e salão.
  assert.ok(status.slice(0, 20).every((s) => s === 404), status.join(","));
  assert.equal(status[20], 429);
  // Outro IP segue normal; o mesmo IP noutro salão também (a chave é por salão).
  assert.equal((await req("GET", `/api/public/meus-agendamentos?telefone=81988887777&codigo=AGD-1-ABCDEF&tenant=${loja.tenant}`, undefined, { "cf-connecting-ip": "192.0.2.89" })).status, 200);
  const outra = await criarSalao(req, "Salão Vizinho");
  assert.equal((await req("GET", `/api/public/meus-agendamentos?telefone=81988887777&codigo=AGD-1-ABCDEF&tenant=${outra.tenant}`, undefined, ip)).status, 200);
});

test("público: agendar tem limite por IP; salão que não existe é 404 sem criar linha", async () => {
  const { req, sqlite } = setup();
  const loja = await criarSalao(req, "Salão Limite");
  const { servico, profissional } = await primeiros(req, loja.tenant);
  const data = proximoDiaUtil();
  const agendar = (i: number, ip: string) => req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: `Robô ${i}`, telefone: `(81) 95555-${String(1000 + i)}`, servico_id: servico, profissional_id: profissional,
    data, hora: "08:00", termo_aceito: true,
  }, { "cf-connecting-ip": ip });
  // Em paralelo, do mesmo IP: no máximo 30 passam (LIMITE_PUBLICO).
  const rajada = await Promise.all(Array.from({ length: 40 }, (_, i) => agendar(i, "192.0.2.10")));
  const aceitos = rajada.filter((r) => r.status === 201).length;
  assert.ok(aceitos <= 30, `${aceitos} agendamentos aceitos do mesmo IP`);
  assert.ok(rajada.some((r) => r.status === 429));
  // Outro IP agenda normalmente (sem teto por salão, que trancaria a agenda).
  assert.equal((await agendar(99, "192.0.2.11")).status, 201);

  for (const rota of ["/api/public/loja", "/api/public/servicos", "/api/public/meus-agendamentos?telefone=81988887777&codigo=AGD-1"]) {
    const sep = rota.includes("?") ? "&" : "?";
    assert.equal((await req("GET", `${rota}${sep}tenant=nao-existe`)).status, 404, rota);
  }
  const post = await req("POST", "/api/public/agendamentos?tenant=nao-existe", { nome: "X", telefone: "81955551111" });
  assert.equal(post.status, 404);
  const linhas = sqlite.prepare("SELECT COUNT(*) as n FROM tenant_plano WHERE tenant_id = 'nao-existe'").get() as { n: number };
  assert.equal(linhas.n, 0, "visita a salão que não existe criou linha de plano");
});

test("público: agendar com o telefone de outra cliente não muda o nome dela nem gasta o pacote", async () => {
  const { req, sqlite } = setup();
  const loja = await criarSalao(req, "Salão Pacote");
  const { servico, profissional } = await primeiros(req, loja.tenant);
  const cliente = await req("POST", "/api/owner/clientes", { name: "Vítima Real", phone: "81944443333" }, loja.auth);
  assert.equal(cliente.status, 201);
  const pacote = sqlite.prepare("SELECT id FROM pacotes WHERE tenant_id = ? ORDER BY id LIMIT 1").get(loja.tenant) as { id: number };
  assert.equal((await req("POST", `/api/owner/clientes/${cliente.body.id}/pacote`, { pacote_id: pacote.id, forma_pagamento: "pix" }, loja.auth)).status, 201);
  const antes = sqlite.prepare("SELECT creditos_restantes FROM pacotes_clientes WHERE cliente_id = ?").get(cliente.body.id) as { creditos_restantes: number };
  const ataque = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "HACKED", telefone: "(81) 94444-3333", servico_id: servico, profissional_id: profissional,
    data: proximoDiaUtil(), hora: "08:00", termo_aceito: true,
  });
  assert.equal(ataque.status, 201);
  assert.equal(ataque.body.credito_origem, "avulso", "a resposta revela que o telefone tem pacote");
  const depois = sqlite.prepare("SELECT creditos_restantes FROM pacotes_clientes WHERE cliente_id = ?").get(cliente.body.id) as { creditos_restantes: number };
  assert.equal(depois.creditos_restantes, antes.creditos_restantes);
  const nome = sqlite.prepare("SELECT name FROM clientes WHERE id = ?").get(cliente.body.id) as { name: string };
  assert.equal(nome.name, "Vítima Real");
});

test("pix: salão cadastrado nunca usa o Pix do Worker; usa o dele", async () => {
  const { req } = setup({ FACIN_PIX_CHAVE: "123e4567-e89b-12d3-a456-426614174000", FACIN_PIX_NOME: "FACIN", FACIN_PIX_CIDADE: "RECIFE" });
  const loja = await criarSalao(req, "Salão Pix");
  assert.equal((await req("PUT", "/api/settings", { sinal_tipo: "fixo", sinal_valor: 10 }, loja.auth)).status, 200);
  const { servico, profissional } = await primeiros(req, loja.tenant);
  const agendar = (hora: string, telefone: string) => req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Cliente Pix", telefone, servico_id: servico, profissional_id: profissional,
    data: proximoDiaUtil(), hora, termo_aceito: true,
  });
  const semPix = await agendar("08:00", "(81) 97777-0001");
  assert.equal(semPix.status, 201, JSON.stringify(semPix.body));
  assert.equal(semPix.body.pix_payload, "", "não pode cair no Pix do Worker");
  const vitrine = await req("GET", `/api/public/loja?tenant=${loja.tenant}`);
  assert.equal(vitrine.body.pix.configurado, false);

  assert.equal((await req("PUT", "/api/settings", { pix_chave: "chave errada" }, loja.auth)).status, 400);
  const salvo = await req("PUT", "/api/settings", { pix_chave: "dona@salaopix.com", pix_nome: "Salao Pix", pix_cidade: "RECIFE" }, loja.auth);
  assert.equal(salvo.status, 200, JSON.stringify(salvo.body));
  const comPix = await agendar("10:00", "(81) 97777-0002");
  assert.equal(comPix.status, 201);
  assert.ok(String(comPix.body.pix_payload).includes("dona@salaopix.com"));
  assert.ok(!String(comPix.body.pix_payload).includes("123e4567"));
});

test("identificador: agendamentos ao mesmo tempo em dois salões não repetem o AGD-N", async () => {
  const { req } = setup();
  const a = await criarSalao(req, "Salão Um");
  const b = await criarSalao(req, "Salão Dois");
  const doA = await primeiros(req, a.tenant);
  const doB = await primeiros(req, b.tenant);
  const data = proximoDiaUtil();
  const pedidos = [a, b, a, b, a, b].map((loja, i) => {
    const ids = loja === a ? doA : doB;
    return req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
      nome: `Cliente ${i}`, telefone: `(81) 96666-000${i}`, servico_id: ids.servico, profissional_id: ids.profissional,
      data, hora: `${String(8 + Math.floor(i / 2) * 2).padStart(2, "0")}:00`, termo_aceito: true,
    });
  });
  const respostas = await Promise.all(pedidos);
  for (const r of respostas) assert.equal(r.status, 201, JSON.stringify(r.body));
  const ids = respostas.map((r) => r.body.identifier as string);
  assert.equal(new Set(ids).size, ids.length, `identificadores repetidos: ${ids.join(", ")}`);
});

test("plano: o dono não marca o pago; só o suporte com o segredo", async () => {
  const { req } = setup({ FACIN_SUPORTE_TOKEN: "segredo-do-suporte" });
  const loja = await criarSalao(req, "Salão Plano");
  const dono = await req("POST", "/api/owner/plano", { plano: "pago" }, loja.auth);
  assert.equal(dono.status, 403);
  assert.equal((await req("GET", "/api/owner/plano", undefined, loja.auth)).body.plano, "gratis");
  const semSegredo = await req("POST", `/api/suporte/plano?tenant=${loja.tenant}`, { plano: "pago" }, { "x-facin-suporte": "chute" });
  assert.equal(semSegredo.status, 401);
  const suporte = await req("POST", `/api/suporte/plano?tenant=${loja.tenant}`, { plano: "pago" }, { "x-facin-suporte": "segredo-do-suporte" });
  assert.equal(suporte.status, 200);
  assert.equal((await req("GET", "/api/owner/plano", undefined, loja.auth)).body.plano, "pago");
});

test("endereço: troca uma vez só, leva plano e uso junto, e não troca no plano pago", async () => {
  const { req, sqlite } = setup({ FACIN_SUPORTE_TOKEN: "segredo-do-suporte" });
  const loja = await criarSalao(req, "Salão Endereço");
  await req("GET", "/api/owner/plano", undefined, loja.auth);
  const { servico, profissional } = await primeiros(req, loja.tenant);
  const r = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Cliente", telefone: "(81) 95555-0000", servico_id: servico, profissional_id: profissional,
    data: proximoDiaUtil(), hora: "08:00", termo_aceito: true,
  });
  assert.equal(r.status, 201);
  // Uma visita à vitrine do endereço novo cria linha solta de plano: a troca não pode quebrar.
  await req("GET", "/api/public/loja?tenant=endereco-novo");
  const troca = await req("POST", "/api/auth/slug", { slug: "endereco-novo" }, loja.auth);
  assert.equal(troca.status, 200, JSON.stringify(troca.body));
  for (const tabela of ["tenant_plano", "uso_mensal", "uso_mensal_item", "agendamentos", "owner_auth"]) {
    const velho = sqlite.prepare(`SELECT COUNT(*) as n FROM ${tabela} WHERE tenant_id = ?`).get(loja.tenant) as { n: number };
    assert.equal(velho.n, 0, `${tabela} ficou no endereço antigo`);
  }
  const uso = sqlite.prepare("SELECT agendamentos FROM uso_mensal WHERE tenant_id = 'endereco-novo'").get() as { agendamentos: number };
  assert.equal(uso.agendamentos, 1);
  const novoAuth = { authorization: `Bearer ${troca.body.token}`, "x-facin-tenant": "endereco-novo" };
  const segunda = await req("POST", "/api/auth/slug", { slug: "outro-endereco" }, novoAuth);
  assert.equal(segunda.status, 403);

  const paga = await criarSalao(req, "Salão Pago");
  await req("POST", `/api/suporte/plano?tenant=${paga.tenant}`, { plano: "pago" }, { "x-facin-suporte": "segredo-do-suporte" });
  const noPago = await req("POST", "/api/auth/slug", { slug: "pago-novo" }, paga.auth);
  assert.equal(noPago.status, 403);
});

/** Salão antigo, criado pelo setup de PIN antes do cadastro: owner_auth e dados, sem linha em `tenants`. */
function salaoOrfao(sqlite: ReturnType<typeof setup>["sqlite"], tenant: string) {
  sqlite.prepare("INSERT INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, 'hash-do-pin', 'segredo-da-vitima')").run(tenant);
  sqlite.prepare("INSERT INTO clientes (tenant_id, name, phone) VALUES (?, 'Cliente da Vítima', '81933332222')").run(tenant);
  sqlite.prepare("INSERT INTO configuracoes (tenant_id, nome) VALUES (?, 'Bela Hair')").run(tenant);
}

function intacto(sqlite: ReturnType<typeof setup>["sqlite"], tenant: string) {
  const auth = sqlite.prepare("SELECT pin_hash, jwt_secret FROM owner_auth WHERE tenant_id = ?").get(tenant) as { pin_hash: string; jwt_secret: string } | undefined;
  assert.equal(auth?.pin_hash, "hash-do-pin", "o acesso da dona antiga foi apagado ou trocado");
  assert.equal(auth?.jwt_secret, "segredo-da-vitima");
  const clientes = sqlite.prepare("SELECT COUNT(*) as n FROM clientes WHERE tenant_id = ? AND name = 'Cliente da Vítima'").get(tenant) as { n: number };
  assert.equal(clientes.n, 1, "a cliente da dona antiga sumiu");
  const conf = sqlite.prepare("SELECT nome FROM configuracoes WHERE tenant_id = ?").get(tenant) as { nome: string } | undefined;
  assert.equal(conf?.nome, "Bela Hair");
  const contas = sqlite.prepare("SELECT COUNT(*) as n FROM tenant_contas WHERE tenant_id = ?").get(tenant) as { n: number };
  assert.equal(contas.n, 0, "outra conta ficou com o salão antigo");
}

test("endereço: trocar para o endereço de um salão antigo (sem linha em tenants) é 409 e não apaga nada", async () => {
  const { req, sqlite } = setup();
  salaoOrfao(sqlite, "bela");
  const atacante = await criarSalao(req, "Salão Atacante");
  const troca = await req("POST", "/api/auth/slug", { slug: "bela" }, atacante.auth);
  assert.equal(troca.status, 409, JSON.stringify(troca.body));
  intacto(sqlite, "bela");
  const meu = sqlite.prepare("SELECT COUNT(*) as n FROM tenants WHERE tenant_id = ?").get(atacante.tenant) as { n: number };
  assert.equal(meu.n, 1, "o salão de quem tentou trocar mudou mesmo com 409");
  // Endereço com dado em qualquer tabela também está em uso, e não só owner_auth.
  sqlite.prepare("INSERT INTO agendamentos (tenant_id, identifier) VALUES ('so-agenda', 'AGD-900')").run();
  assert.equal((await req("POST", "/api/auth/slug", { slug: "so-agenda" }, atacante.auth)).status, 409);
});

test("cadastro: nome de salão antigo (sem linha em tenants) não entrega o salão nem o segredo dele", async () => {
  const { req, sqlite } = setup();
  salaoOrfao(sqlite, "bela");
  const r = await req("POST", "/api/auth/cadastro", { email: "nova@bela.com", senha: "senha123", nome_salao: "Bela" }, { "cf-connecting-ip": "198.51.100.200" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.notEqual(r.body.tenant, "bela");
  intacto(sqlite, "bela");
  const alheio = await req("GET", "/api/owner/clientes", undefined, { authorization: `Bearer ${r.body.token}`, "x-facin-tenant": "bela" });
  assert.equal(alheio.status, 401);
  const proprio = await req("GET", "/api/owner/clientes", undefined, { authorization: `Bearer ${r.body.token}`, "x-facin-tenant": r.body.tenant });
  assert.equal(proprio.status, 200);
  assert.ok(!JSON.stringify(proprio.body).includes("Cliente da Vítima"));
});

test("google: e-mail cadastrado com senha (talvez por outra pessoa) não liga nem entra pelo Google", async (t) => {
  const original = globalThis.fetch;
  const clientId = "cliente.apps.googleusercontent.com";
  globalThis.fetch = (async () => new Response(JSON.stringify({
    aud: clientId, iss: "https://accounts.google.com", email_verified: "true",
    exp: String(Math.floor(Date.now() / 1000) + 600), email: "dona.real@gmail.com", sub: "google-sub-real", name: "Dona",
  }), { status: 200 })) as typeof fetch;
  t.after(() => { globalThis.fetch = original; });
  const { req, sqlite } = setup({ GOOGLE_CLIENT_ID: clientId });
  // Alguém cadastrou antes o e-mail da dona, com senha dele.
  const pre = await req("POST", "/api/auth/cadastro", { email: "dona.real@gmail.com", senha: "senhaDoAtacante", nome_salao: "Armadilha" }, { "cf-connecting-ip": "198.51.100.201" });
  assert.equal(pre.status, 201);
  const google = await req("POST", "/api/auth/google", { id_token: "token-valido" });
  assert.equal(google.status, 409, JSON.stringify(google.body));
  assert.equal(google.body.token, undefined);
  const conta = sqlite.prepare("SELECT google_sub FROM tenant_contas WHERE email = 'dona.real@gmail.com'").get() as { google_sub: string };
  assert.equal(conta.google_sub, "", "o Google foi ligado à conta pré-cadastrada");
  // Conta nova pelo Google entra, e a segunda vez entra pelo google_sub.
  globalThis.fetch = (async () => new Response(JSON.stringify({
    aud: clientId, iss: "accounts.google.com", email_verified: true,
    exp: String(Math.floor(Date.now() / 1000) + 600), email: "outra@gmail.com", sub: "sub-outra", name: "Outra",
  }), { status: 200 })) as typeof fetch;
  const nova = await req("POST", "/api/auth/google", { id_token: "t" }, { "cf-connecting-ip": "198.51.100.202" });
  assert.equal(nova.status, 201, JSON.stringify(nova.body));
  const denovo = await req("POST", "/api/auth/google", { id_token: "t" });
  assert.equal(denovo.status, 200);
  assert.equal(denovo.body.tenant, nova.body.tenant);
});

test("senha nova pelo /recuperar derruba os tokens antigos; PIN só troca com o PIN atual ou a senha", async () => {
  const { req } = setup();
  const loja = await criarSalao(req, "Salão Sessão");
  // PIN novo de 4 dígitos não vale, nem logado.
  assert.equal((await req("POST", "/api/owner/setup", { pin: "1357" }, loja.auth)).status, 400);
  assert.equal((await req("POST", "/api/owner/setup", { pin: "135790" }, loja.auth)).status, 200);
  // Token sozinho não troca o PIN existente.
  assert.equal((await req("POST", "/api/owner/setup", { pin: "999999" }, loja.auth)).status, 409);
  assert.equal((await req("POST", "/api/owner/pin", { pin: "999999" }, loja.auth)).status, 401);
  assert.equal((await req("POST", "/api/owner/pin", { pin_atual: "000000", pin: "999999" }, loja.auth)).status, 401);
  // Com o PIN atual, trocar para 4 dígitos é recusado.
  assert.equal((await req("POST", "/api/owner/pin", { pin_atual: "135790", pin: "2468" }, loja.auth)).status, 400);
  // Com o PIN atual troca, e o token antigo cai.
  const troca = await req("POST", "/api/owner/pin", { pin_atual: "135790", pin: "246802" }, loja.auth);
  assert.equal(troca.status, 200, JSON.stringify(troca.body));
  assert.equal((await req("GET", "/api/owner/clientes", undefined, loja.auth)).status, 401);
  const auth2 = { authorization: `Bearer ${troca.body.token}`, "x-facin-tenant": loja.tenant };
  assert.equal((await req("GET", "/api/owner/clientes", undefined, auth2)).status, 200);
  // A dona tira um PIN que não conhece (plantado) com a senha da conta.
  const tira = await req("POST", "/api/owner/pin", { senha: "senha123", pin: "" }, auth2);
  assert.equal(tira.status, 200);
  assert.equal((await req("POST", "/api/owner/login", { pin: "246802" }, { "x-facin-tenant": loja.tenant })).status, 401);
  const auth3 = { authorization: `Bearer ${tira.body.token}`, "x-facin-tenant": loja.tenant };
  assert.equal((await req("POST", "/api/owner/setup", { pin: "112233" }, auth3)).status, 200);

  // Quem sabe o PIN troca a senha: a sessão aberta antes (de quem quer que seja) cai.
  const rec = await req("POST", "/api/auth/recuperar", { email: loja.email, pin: "112233", senha: "senhaNova1" });
  assert.equal(rec.status, 200, JSON.stringify(rec.body));
  assert.equal((await req("GET", "/api/owner/clientes", undefined, auth3)).status, 401, "token antigo ainda vale depois da senha nova");
  assert.equal((await req("GET", "/api/owner/clientes", undefined, { authorization: `Bearer ${rec.body.token}`, "x-facin-tenant": loja.tenant })).status, 200);
  assert.equal((await req("POST", "/api/auth/login", { email: loja.email, senha: "senhaNova1" })).status, 200);
});

test("plano grátis: tirar da lista de espera confere a vaga e o teto do mês", async () => {
  const { req, sqlite } = setup();
  const loja = await criarSalao(req, "Salão Espera");
  const { servico, profissional } = await primeiros(req, loja.tenant);
  const data = proximoDiaUtil();
  const marcar = (i: number) => req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: `Cliente ${i}`, telefone: `(81) 93333-100${i}`, servico_id: servico, profissional_id: profissional,
    data, hora: "08:00", termo_aceito: true,
  }, { "cf-connecting-ip": `192.0.2.${150 + i}` });
  const primeiro = await marcar(1);
  const espera = await marcar(2);
  assert.equal(espera.body.lista_espera, true);
  const id = (sqlite.prepare("SELECT id FROM agendamentos WHERE identifier = ?").get(espera.body.identifier) as { id: number }).id;
  // Vaga ocupada: não promove.
  const cheio = await req("PATCH", `/api/owner/agendamentos/${id}/status`, { status: "agendado" }, loja.auth);
  assert.equal(cheio.status, 409);
  const idPrimeiro = (sqlite.prepare("SELECT id FROM agendamentos WHERE identifier = ?").get(primeiro.body.identifier) as { id: number }).id;
  sqlite.prepare("UPDATE agendamentos SET status = 'cancelado' WHERE id = ?").run(idPrimeiro);
  // Teto do grátis estourado e as 72 h já passaram: não promove.
  const mes = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7);
  sqlite.prepare("UPDATE uso_mensal SET agendamentos = 30 WHERE tenant_id = ? AND mes = ?").run(loja.tenant, mes);
  sqlite.prepare("UPDATE tenant_plano SET carencia_mes = ?, carencia_aberta_em = '2000-01-01T00:00:00Z', carencia_ate = '2000-01-04T00:00:00Z' WHERE tenant_id = ?").run(mes, loja.tenant);
  const teto = await req("PATCH", `/api/owner/agendamentos/${id}/status`, { status: "agendado" }, loja.auth);
  assert.equal(teto.status, 403, JSON.stringify(teto.body));
  // Abaixo do teto: promove e conta no mês.
  sqlite.prepare("UPDATE uso_mensal SET agendamentos = 5 WHERE tenant_id = ? AND mes = ?").run(loja.tenant, mes);
  const ok = await req("PATCH", `/api/owner/agendamentos/${id}/status`, { status: "agendado" }, loja.auth);
  assert.equal(ok.status, 200);
  const uso = sqlite.prepare("SELECT agendamentos FROM uso_mensal WHERE tenant_id = ? AND mes = ?").get(loja.tenant, mes) as { agendamentos: number };
  assert.equal(uso.agendamentos, 6);
});

test("suporte: sem ?tenant= não cai no piloto", async () => {
  const { req } = setup({ FACIN_SUPORTE_TOKEN: "segredo-do-suporte" });
  const r = await req("POST", "/api/suporte/plano", { plano: "pago" }, { "x-facin-suporte": "segredo-do-suporte" });
  assert.equal(r.status, 400);
});

/* ---------- Rodada 3 (segunda revisão independente) ---------- */

function respostaGoogle(clientId: string, email: string, sub: string) {
  return (async () => new Response(JSON.stringify({
    aud: clientId, iss: "https://accounts.google.com", email_verified: "true",
    exp: String(Math.floor(Date.now() / 1000) + 600), email, sub, name: "Pessoa",
  }), { status: 200 })) as typeof fetch;
}

test("google: id plantado na conta da vítima não entra com o Google de outro e-mail (409, sem token)", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const clientId = "cliente.apps.googleusercontent.com";
  const { req, sqlite } = setup({ GOOGLE_CLIENT_ID: clientId });
  const vitima = await criarSalao(req, "Salão Plantado");
  // O código antigo gravava o `sub` de um token sem assinatura: o atacante
  // deixou o id do Google DELE na conta da vítima.
  sqlite.prepare("UPDATE tenant_contas SET google_sub = 'sub-do-atacante' WHERE email = ?").run(vitima.email);
  globalThis.fetch = respostaGoogle(clientId, "atacante@gmail.com", "sub-do-atacante");
  const r = await req("POST", "/api/auth/google", { id_token: "token-verdadeiro-do-atacante" });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.token, undefined);
  // O dono de verdade (mesmo e-mail) continua entrando pelo Google ligado.
  sqlite.prepare("UPDATE tenant_contas SET google_sub = 'sub-da-dona' WHERE email = ?").run(vitima.email);
  globalThis.fetch = respostaGoogle(clientId, vitima.email.toUpperCase(), "sub-da-dona");
  const dona = await req("POST", "/api/auth/google", { id_token: "t" });
  assert.equal(dona.status, 200, JSON.stringify(dona.body));
  assert.equal(dona.body.tenant, vitima.tenant);
});

test("código público: sabendo o telefone e o próprio código, chutar o do vizinho não acha; código antigo só pelo salão", async () => {
  const { req, sqlite } = setup();
  const loja = await criarSalao(req, "Salão Código");
  const { servico, profissional } = await primeiros(req, loja.tenant);
  const data = proximoDiaUtil();
  const marcar = (nome: string, telefone: string, hora: string, ip: string) => req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome, telefone, servico_id: servico, profissional_id: profissional, data, hora, termo_aceito: true,
  }, { "cf-connecting-ip": ip });
  const vitima = await marcar("Vítima", "(81) 97777-1111", "09:00", "192.0.2.201");
  const atacante = await marcar("Atacante", "(81) 96666-2222", "10:00", "192.0.2.202");
  assert.equal(vitima.status, 201);
  assert.equal(atacante.status, 201);
  const meu = atacante.body.identifier as string;
  assert.match(meu, /^AGD-\d+-[A-HJ-NP-Z2-9]{6}$/);
  const n = Number(meu.split("-")[1]);
  // Chutes com o telefone da vítima: número anterior no formato antigo, e
  // com o final do próprio código (o atacante só conhece o dele).
  const ip = { "cf-connecting-ip": "192.0.2.203" };
  for (const chute of [`AGD-${n - 1}`, `AGD-${n - 1}-${meu.slice(-6)}`, `AGD-${n - 1}-AAAAAA`]) {
    const r = await req("POST", `/api/public/agendamentos/${chute}/cancelar?tenant=${loja.tenant}`, { telefone: "81977771111" }, ip);
    assert.notEqual(r.status, 200, chute);
  }
  const salvo = sqlite.prepare("SELECT status FROM agendamentos WHERE identifier = ?").get(vitima.body.identifier) as { status: string };
  assert.equal(salvo.status, "agendado");
  // Código antigo (sem final aleatório) é recusado na rota pública com aviso...
  sqlite.prepare("UPDATE agendamentos SET identifier = 'AGD-7' WHERE identifier = ?").run(vitima.body.identifier);
  const antigo = await req("GET", `/api/public/meus-agendamentos?telefone=81977771111&codigo=AGD-7&tenant=${loja.tenant}`, undefined, ip);
  assert.equal(antigo.status, 400);
  assert.match(String(antigo.body.error), /fale com o salão/);
  assert.equal((await req("POST", `/api/public/agendamentos/AGD-7/cancelar?tenant=${loja.tenant}`, { telefone: "81977771111" }, ip)).status, 400);
  // ... e a dona segue vendo e cancelando pelo painel.
  const painel = await req("GET", `/api/owner/agendamentos?data=${data}`, undefined, loja.auth);
  const visto = painel.body.agendamentos.find((b: { identifier: string }) => b.identifier === "AGD-7");
  assert.ok(visto);
  assert.equal((await req("PATCH", `/api/owner/agendamentos/${visto.id}/status`, { status: "cancelado" }, loja.auth)).status, 200);
});

test("limite público: erro de formulário não conta; IPv6 conta pelo bloco /64", async () => {
  const { req } = setup();
  const loja = await criarSalao(req, "Salão IPv6");
  const { servico, profissional } = await primeiros(req, loja.tenant);
  const data = proximoDiaUtil();
  const ip = { "cf-connecting-ip": "192.0.2.210" };
  // 35 pedidos com erro de formulário do mesmo IP...
  for (let i = 0; i < 35; i++) {
    const r = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
      nome: "Cliente", telefone: "123", servico_id: servico, profissional_id: profissional, data, hora: "09:00", termo_aceito: true,
    }, ip);
    assert.equal(r.status, 400);
  }
  // ... e o agendamento certo seguinte passa.
  const certo = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Cliente Certa", telefone: "(81) 92222-0000", servico_id: servico, profissional_id: profissional, data, hora: "09:00", termo_aceito: true,
  }, ip);
  assert.equal(certo.status, 201, JSON.stringify(certo.body));
  // 4 endereços vizinhos do mesmo /64, 12 pedidos cada: no máximo 30 criados.
  let criados = 0;
  for (let e = 1; e <= 4; e++) {
    for (let i = 0; i < 12; i++) {
      const r = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
        nome: `Robô ${e}-${i}`, telefone: `(81) 9${e}${String(i).padStart(3, "0")}-0000`, servico_id: servico, profissional_id: profissional,
        data, hora: "10:00", termo_aceito: true,
      }, { "cf-connecting-ip": `2001:db8:aa:bb::${e}` });
      if (r.status === 201) criados++;
    }
  }
  assert.ok(criados <= 30, `${criados} agendamentos criados pelo mesmo /64`);
});

test("endereço antigo fica reservado: cadastro e troca não pegam; rotas públicas nele dão 404 sem criar linha", async () => {
  const { req, sqlite } = setup();
  const ana = await criarSalao(req, "Studio Ana");
  assert.equal(ana.tenant, "studio-ana");
  const troca = await req("POST", "/api/auth/slug", { slug: "ana-nova" }, ana.auth);
  assert.equal(troca.status, 200, JSON.stringify(troca.body));
  // Cadastro com o mesmo nome não recebe o endereço antigo.
  const outra = await criarSalao(req, "Studio Ana");
  assert.notEqual(outra.tenant, "studio-ana");
  // Troca de outro salão para o endereço antigo: 409.
  const pega = await req("POST", "/api/auth/slug", { slug: "studio-ana" }, outra.auth);
  assert.equal(pega.status, 409);
  // Rotas públicas no endereço antigo: 404, e nada criado.
  assert.equal((await req("GET", "/api/public/loja?tenant=studio-ana")).status, 404);
  const post = await req("POST", "/api/public/agendamentos?tenant=studio-ana", { nome: "Cliente", telefone: "81955551111" });
  assert.equal(post.status, 404);
  for (const tabela of ["tenants", "tenant_plano", "clientes", "agendamentos", "owner_auth"]) {
    const n = sqlite.prepare(`SELECT COUNT(*) as n FROM ${tabela} WHERE tenant_id = 'studio-ana'`).get() as { n: number };
    assert.equal(n.n, 0, tabela);
  }
});

test("corrida: duas trocas de endereço ao mesmo tempo não dividem o salão", async () => {
  const { req, sqlite } = setup({}, true);
  const loja = await criarSalao(req, "Salão Corrida");
  const [a, b] = await Promise.all([
    req("POST", "/api/auth/slug", { slug: "destino-a" }, loja.auth),
    req("POST", "/api/auth/slug", { slug: "destino-b" }, loja.auth),
  ]);
  const ok = [a, b].filter((r) => r.status === 200);
  assert.equal(ok.length, 1, `${a.status} ${b.status}`);
  const destino = ok[0].body.tenant as string;
  for (const tabela of ["tenants", "owner_auth", "tenant_contas", "servicos", "profissionais"]) {
    const linhas = sqlite.prepare(`SELECT DISTINCT tenant_id FROM ${tabela} WHERE tenant_id IN (?, ?, ?)`).all(loja.tenant, "destino-a", "destino-b") as Array<{ tenant_id: string }>;
    assert.deepEqual(linhas.map((l) => l.tenant_id), [destino], tabela);
  }
});

test("corrida: cinco agendamentos ao mesmo tempo na última vaga — só um fica na agenda", async () => {
  const { req, sqlite } = setup({}, true);
  const loja = await criarSalao(req, "Salão Vaga");
  const { servico, profissional } = await primeiros(req, loja.tenant);
  const data = proximoDiaUtil();
  const rajada = await Promise.all(Array.from({ length: 5 }, (_, i) => req("POST", "/api/owner/agendamentos", {
    nome: `Cliente ${i}`, telefone: `(81) 98111-000${i}`, servico_id: servico, profissional_id: profissional, data, hora: "14:00",
  }, loja.auth)));
  const naAgenda = sqlite.prepare(
    "SELECT COUNT(*) as n FROM agendamentos WHERE tenant_id = ? AND scheduled_date = ? AND start_time = '14:00' AND status = 'agendado'",
  ).get(loja.tenant, data) as { n: number };
  const capacidade = (sqlite.prepare("SELECT capacidade FROM servicos WHERE id = ?").get(servico) as { capacidade: number }).capacidade;
  assert.ok(naAgenda.n <= capacidade, `${naAgenda.n} na agenda com capacidade ${capacidade}: ${rajada.map((r) => r.status).join(",")}`);
});

test("corrida: cancelar cinco vezes ao mesmo tempo devolve o crédito do pacote uma vez só; usar-pacote também gasta um", async () => {
  const { req, sqlite } = setup({}, true);
  const loja = await criarSalao(req, "Salão Estorno");
  const { servico, profissional } = await primeiros(req, loja.tenant);
  const cliente = await req("POST", "/api/owner/clientes", { name: "Cliente Pacote", phone: "81944445555" }, loja.auth);
  const pacote = sqlite.prepare("SELECT id FROM pacotes WHERE tenant_id = ? ORDER BY id LIMIT 1").get(loja.tenant) as { id: number };
  assert.equal((await req("POST", `/api/owner/clientes/${cliente.body.id}/pacote`, { pacote_id: pacote.id, forma_pagamento: "pix" }, loja.auth)).status, 201);
  const saldo = () => (sqlite.prepare("SELECT creditos_restantes as n FROM pacotes_clientes WHERE cliente_id = ?").get(cliente.body.id) as { n: number }).n;
  const inicial = saldo();
  const data = proximoDiaUtil();
  const ag = await req("POST", "/api/owner/agendamentos", {
    nome: "Cliente Pacote", telefone: "81944445555", servico_id: servico, profissional_id: profissional, data, hora: "15:00",
  }, loja.auth);
  assert.equal(ag.status, 201, JSON.stringify(ag.body));
  assert.equal(saldo(), inicial - 1);
  const id = (sqlite.prepare("SELECT id FROM agendamentos WHERE identifier = ?").get(ag.body.identifier) as { id: number }).id;
  await Promise.all(Array.from({ length: 5 }, () => req("PATCH", `/api/owner/agendamentos/${id}/status`, { status: "cancelado" }, loja.auth)));
  assert.equal(saldo(), inicial, "o crédito foi devolvido mais de uma vez");

  // Agendamento pela agenda pública (avulso) e quatro cliques em "usar pacote".
  const pub = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Cliente Pacote", telefone: "81944445555", servico_id: servico, profissional_id: profissional, data, hora: "16:00", termo_aceito: true,
  });
  assert.equal(pub.status, 201);
  const idPub = (sqlite.prepare("SELECT id FROM agendamentos WHERE identifier = ?").get(pub.body.identifier) as { id: number }).id;
  const cliques = await Promise.all(Array.from({ length: 4 }, () => req("POST", `/api/owner/agendamentos/${idPub}/usar-pacote`, {}, loja.auth)));
  assert.equal(cliques.filter((r) => r.status === 200).length, 1, cliques.map((r) => r.status).join(","));
  assert.equal(saldo(), inicial - 1);
});

test("lista de espera: sair de novo não conta duas vezes; remarcar da espera para horário livre entra na agenda", async () => {
  const { req, sqlite } = setup();
  const loja = await criarSalao(req, "Salão Volta");
  const { servico, profissional } = await primeiros(req, loja.tenant);
  const data = proximoDiaUtil();
  const mes = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7);
  const ag = await req("POST", "/api/owner/agendamentos", {
    nome: "Cliente Volta", telefone: "(81) 95555-7777", servico_id: servico, profissional_id: profissional, data, hora: "11:00",
  }, loja.auth);
  const id = (sqlite.prepare("SELECT id FROM agendamentos WHERE identifier = ?").get(ag.body.identifier) as { id: number }).id;
  assert.equal((await req("PATCH", `/api/owner/agendamentos/${id}/status`, { status: "lista_espera" }, loja.auth)).status, 200);
  // Teto vencido, mas este agendamento já foi contado: volta sem 403 e sem contar de novo.
  sqlite.prepare("UPDATE uso_mensal SET agendamentos = 30 WHERE tenant_id = ? AND mes = ?").run(loja.tenant, mes);
  sqlite.prepare("UPDATE tenant_plano SET carencia_mes = ?, carencia_aberta_em = '2000-01-01T00:00:00Z', carencia_ate = '2000-01-04T00:00:00Z' WHERE tenant_id = ?").run(mes, loja.tenant);
  const volta = await req("PATCH", `/api/owner/agendamentos/${id}/status`, { status: "agendado" }, loja.auth);
  assert.equal(volta.status, 200, JSON.stringify(volta.body));
  const uso = sqlite.prepare("SELECT agendamentos FROM uso_mensal WHERE tenant_id = ? AND mes = ?").get(loja.tenant, mes) as { agendamentos: number };
  assert.equal(uso.agendamentos, 30);

  // Remarcar pela agenda pública um agendamento da espera para horário livre.
  sqlite.prepare("UPDATE uso_mensal SET agendamentos = 1 WHERE tenant_id = ? AND mes = ?").run(loja.tenant, mes);
  const p1 = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Primeira", telefone: "(81) 95555-1000", servico_id: servico, profissional_id: profissional, data, hora: "13:00", termo_aceito: true,
  });
  const p2 = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Segunda", telefone: "(81) 95555-2000", servico_id: servico, profissional_id: profissional, data, hora: "13:00", termo_aceito: true,
  });
  assert.equal(p1.body.lista_espera, false);
  assert.equal(p2.body.lista_espera, true);
  const rem = await req("POST", `/api/public/agendamentos/${p2.body.identifier}/remarcar?tenant=${loja.tenant}`, {
    telefone: "81955552000", data, hora: "17:00",
  });
  assert.equal(rem.status, 200, JSON.stringify(rem.body));
  assert.equal(rem.body.booking.status, "agendado");
});

test("rodada 2: /recuperar errado não tranca o login por senha; erro no cadastro não gasta o limite; ?tenant= inválido é 400", async () => {
  const { req } = setup();
  const loja = await criarSalao(req, "Salão Trava");
  for (let i = 0; i < 6; i++) {
    await req("POST", "/api/auth/recuperar", { email: loja.email, pin: "000000", senha: "qualquer1" }, { "cf-connecting-ip": `198.51.100.${150 + i}` });
  }
  assert.equal((await req("POST", "/api/auth/login", { email: loja.email, senha: "senha123" }, { "cf-connecting-ip": "198.51.100.170" })).status, 200);

  const ip = { "cf-connecting-ip": "203.0.113.77" };
  for (let i = 0; i < 6; i++) {
    assert.equal((await req("POST", "/api/auth/cadastro", { email: `erro${i}@x.com`, senha: "123", nome_salao: "Erro" }, ip)).status, 400);
  }
  assert.equal((await req("POST", "/api/auth/cadastro", { email: loja.email, senha: "senha123", nome_salao: "Repetido" }, ip)).status, 409);
  assert.equal((await req("POST", "/api/auth/cadastro", { email: "certo@x.com", senha: "senha123", nome_salao: "Certo" }, ip)).status, 201);

  // ?tenant= fora do padrão não cai no piloto: `?tenant=SUP` marcava o `default` como pago.
  const sup = await req("POST", "/api/suporte/plano?tenant=SUP", { plano: "pago" }, SUPORTE);
  assert.equal(sup.status, 400);
  assert.equal((await req("GET", "/api/public/loja?tenant=Bela%20")).status, 400);
});
