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

function setup(envExtra: Record<string, unknown> = {}) {
  const { db, sqlite } = makeTestDb();
  const app = createApp();
  const env = { DB: db as never, ...envExtra };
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
  const ataque = await req("POST", "/api/owner/setup", { pin: "1234" }, { "x-facin-tenant": vitima.tenant });
  assert.equal(ataque.status, 401);
  const row = sqlite.prepare("SELECT pin_hash FROM owner_auth WHERE tenant_id = ?").get(vitima.tenant) as { pin_hash: string };
  assert.equal(row.pin_hash, "", "o PIN do salão foi sobrescrito sem login");
  const login = await req("POST", "/api/owner/login", { pin: "1234" }, { "x-facin-tenant": vitima.tenant });
  assert.equal(login.status, 401);
  // Com o piloto já tendo dono, o `default` também não cria PIN sem token.
  const piloto = await req("POST", "/api/owner/setup", { pin: "1234" });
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
  assert.equal((await req("POST", "/api/owner/setup", { pin: "2468" })).status, 200);
  const rajada = await Promise.all(Array.from({ length: 30 }, (_, i) =>
    req("POST", "/api/owner/login", { pin: String(1000 + i) }, { "cf-connecting-ip": `203.0.113.${100 + (i % 3)}` })));
  const conferidos = rajada.filter((r) => r.status !== 429).length;
  assert.ok(conferidos <= 5, `${conferidos} PINs conferidos`);
  // O mesmo PIN também conta em /api/auth/recuperar (mesma chave pin:<tenant>).
  assert.equal((await req("POST", "/api/owner/login", { pin: "2468" })).status, 429);
});

test("limite: 5 PINs errados bloqueiam o 6º, até o certo; senha e cadastro também", async () => {
  const { req } = setup();
  assert.equal((await req("POST", "/api/owner/setup", { pin: "2468" })).status, 200);
  for (let i = 0; i < 5; i++) {
    const r = await req("POST", "/api/owner/login", { pin: "1111" }, { "cf-connecting-ip": "203.0.113.9" });
    assert.equal(r.status, 401);
  }
  const bloqueado = await req("POST", "/api/owner/login", { pin: "2468" }, { "cf-connecting-ip": "203.0.113.10" });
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
  const outro = `AGD-${Number(codigo.split("-")[1]) + 1}`;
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
  for (let i = 1; i <= 12; i++) {
    status.push((await req("POST", `/api/public/agendamentos/AGD-${i}/cancelar?tenant=${loja.tenant}`, { telefone: "81988887777" }, ip)).status);
  }
  assert.ok(status.slice(0, 10).every((s) => s === 404), status.join(","));
  assert.equal(status[10], 429);
  // Outro IP segue normal.
  assert.equal((await req("GET", `/api/public/meus-agendamentos?telefone=81988887777&codigo=AGD-1&tenant=${loja.tenant}`, undefined, { "cf-connecting-ip": "192.0.2.89" })).status, 200);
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
  // Em paralelo, do mesmo IP: no máximo 10 passam.
  const rajada = await Promise.all(Array.from({ length: 30 }, (_, i) => agendar(i, "192.0.2.10")));
  const aceitos = rajada.filter((r) => r.status === 201).length;
  assert.ok(aceitos <= 10, `${aceitos} agendamentos aceitos do mesmo IP`);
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
  assert.equal((await req("POST", "/api/owner/setup", { pin: "1357" }, loja.auth)).status, 200);
  // Token sozinho não troca o PIN existente.
  assert.equal((await req("POST", "/api/owner/setup", { pin: "9999" }, loja.auth)).status, 409);
  assert.equal((await req("POST", "/api/owner/pin", { pin: "9999" }, loja.auth)).status, 401);
  assert.equal((await req("POST", "/api/owner/pin", { pin_atual: "0000", pin: "9999" }, loja.auth)).status, 401);
  // Com o PIN atual troca, e o token antigo cai.
  const troca = await req("POST", "/api/owner/pin", { pin_atual: "1357", pin: "2468" }, loja.auth);
  assert.equal(troca.status, 200, JSON.stringify(troca.body));
  assert.equal((await req("GET", "/api/owner/clientes", undefined, loja.auth)).status, 401);
  const auth2 = { authorization: `Bearer ${troca.body.token}`, "x-facin-tenant": loja.tenant };
  assert.equal((await req("GET", "/api/owner/clientes", undefined, auth2)).status, 200);
  // A dona tira um PIN que não conhece (plantado) com a senha da conta.
  const tira = await req("POST", "/api/owner/pin", { senha: "senha123", pin: "" }, auth2);
  assert.equal(tira.status, 200);
  assert.equal((await req("POST", "/api/owner/login", { pin: "2468" }, { "x-facin-tenant": loja.tenant })).status, 401);
  const auth3 = { authorization: `Bearer ${tira.body.token}`, "x-facin-tenant": loja.tenant };
  assert.equal((await req("POST", "/api/owner/setup", { pin: "1122" }, auth3)).status, 200);

  // Quem sabe o PIN troca a senha: a sessão aberta antes (de quem quer que seja) cai.
  const rec = await req("POST", "/api/auth/recuperar", { email: loja.email, pin: "1122", senha: "senhaNova1" });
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
