/**
 * Rotas do dono — painel, PIN, agendamentos, cadastros, pacotes,
 * produtos e caixa.
 *
 * O PIN (setup/login/status) é público por necessidade; o resto passa
 * pela guarda do index.ts e exige o token do dono do próprio tenant.
 * O login por PIN tem limite de tentativas por tenant e por IP.
 */
import { Hono } from "hono";
import { get, query, run } from "../db.ts";
import { tenantId } from "../lib/tenancy.ts";
import {
  requireOwner, requireOwnerStrict, setupOwnerPin, loginOwnerPin, ownerHasPin, criarPinDaConta,
  trocarPin, girarSegredo,
} from "../lib/auth.ts";
import { pedidoDoSuporte } from "../lib/suporte.ts";
import { LIMITE_CONTA, LIMITE_IP, ipDoPedido, tentar, limparTentativas, mensagemBloqueio } from "../core/limite.ts";
import { getSettings, nomeDaLoja } from "../lib/settings.ts";
import { createBooking, cancelBooking, pacoteComCredito } from "../lib/create-booking.ts";
import {
  getBooking, listBookingsForDate, caixaDoDia, caixaDoPeriodo, resumoDoDia,
  canTransition, calcularComissao, promoverListaEspera, vagasOcupadas, SQL_TEM_VAGA,
} from "../lib/bookings.ts";
import {
  lerPlano, planoPago, podeMarcarAgendamento, registrarAgendamentoNaAgenda, MSG_CAIXA_PERIODO, MSG_PRODUTOS,
} from "../lib/plg.ts";
import { isValidDateBR } from "../../shared/format.ts";
import { carregarAgendamentoFila, gerarFilaParaAgendamento, cancelarFilaPendente } from "../lib/lembretes.ts";
import { ensureSeeded } from "../seed.ts";

export const ownerRoutes = new Hono();

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

async function guard(c: Parameters<typeof requireOwner>[0]) {
  const owner = await requireOwner(c);
  if (!owner) return null;
  return owner;
}

/* ---------- PIN do dono ---------- */

// Logado na conta, o setup cria o primeiro PIN do salão (6 a 8 dígitos).
// Sem token, só o suporte (header x-facin-suporte) cria o primeiro PIN do
// piloto `default`; para qualquer outro pedido sem token, 404.
ownerRoutes.post("/api/owner/setup", async (c) => {
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { pin?: string } | null;
  const pin = String(body?.pin ?? "");
  if (await requireOwner(c as never)) {
    const result = await criarPinDaConta(tenant, pin);
    if (!result.ok) return c.json({ error: result.error }, result.status ?? 400);
    return c.json({ ok: true });
  }
  const result = await setupOwnerPin(c, tenant, pin, pedidoDoSuporte(c as never));
  if (!result.ok) return c.json({ error: result.error }, result.status ?? 400);
  return c.json({ ok: true });
});

ownerRoutes.post("/api/owner/login", async (c) => {
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { pin?: string } | null;
  // Conta ANTES de conferir: rajada em paralelo não passa do limite.
  const chavePin = `pin:${tenant}`;
  const espera = await tentar([[chavePin, LIMITE_CONTA], [`ip:${ipDoPedido(c)}`, LIMITE_IP]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const result = await loginOwnerPin(c, tenant, String(body?.pin ?? ""));
  if (!result.ok) return c.json({ error: result.error }, 401);
  await limparTentativas(chavePin);
  return c.json({ ok: true, token: result.token, tenant });
});

/**
 * Troca ou tira o PIN (logado): exige o PIN atual ou a senha da conta.
 * Serve também para a dona tirar um PIN que ela não criou (o setup aberto
 * antigo deixava qualquer um criar). Gira o segredo: tokens antigos caem.
 */
ownerRoutes.post("/api/owner/pin", async (c) => {
  const tenant = tenantId(c);
  if (!(await requireOwner(c as never))) return c.json({ error: "Login necessário." }, 401);
  const body = await c.req.json().catch(() => null) as { pin_atual?: string; senha?: string; pin?: string } | null;
  const chavePin = `pin:${tenant}`;
  const espera = await tentar([[chavePin, LIMITE_CONTA], [`ip:${ipDoPedido(c)}`, LIMITE_IP]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const result = await trocarPin(
    tenant,
    { pinAtual: String(body?.pin_atual ?? "").trim(), senha: String(body?.senha ?? "") },
    String(body?.pin ?? "").trim(),
  );
  if (!result.ok) return c.json({ error: result.error }, result.status ?? 400);
  await limparTentativas(chavePin);
  return c.json({ ok: true, token: await girarSegredo(tenant), tenant });
});

ownerRoutes.get("/api/owner/status", async (c) => {
  const tenant = tenantId(c);
  const hasPin = await ownerHasPin(c, tenant);
  return c.json({ tenant, hasPin });
});

ownerRoutes.get("/api/owner/me", async (c) => {
  const owner = await requireOwnerStrict(c);
  if (!owner) return c.json({ error: "Login necessário." }, 401);
  return c.json({ tenant: owner.tenant, iss: owner.iss ?? null });
});

/* ---------- Resumo e caixa ---------- */

ownerRoutes.get("/api/owner/resumo", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const data = c.req.query("data") ?? todayISO();
  const resumo = await resumoDoDia(tenant, data);
  const settings = await getSettings(tenant);
  return c.json({ ...resumo, shopName: await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined) });
});

ownerRoutes.get("/api/owner/caixa", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const de = c.req.query("de");
  const ate = c.req.query("ate");
  if (de && ate) {
    if (!isValidDateBR(de) || !isValidDateBR(ate) || de > ate) {
      return c.json({ error: "Informe o período com início e fim." }, 400);
    }
    if (de !== ate && !planoPago(await lerPlano(tenant))) {
      return c.json({ error: MSG_CAIXA_PERIODO }, 403);
    }
    if (de === ate) return c.json(await caixaDoDia(tenant, de));
    return c.json(await caixaDoPeriodo(tenant, de, ate));
  }
  const data = c.req.query("data") ?? todayISO();
  const caixa = await caixaDoDia(tenant, data);
  return c.json(caixa);
});

/* ---------- Agendamentos ---------- */

ownerRoutes.get("/api/owner/agendamentos", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const data = c.req.query("data");
  const status = c.req.query("status");
  const clienteId = Number(c.req.query("cliente_id") ?? 0);
  let rows;
  if (data) {
    rows = await listBookingsForDate(tenant, data);
  } else if (clienteId > 0) {
    rows = await query(
      `SELECT b.*, c.name as cliente_name, c.phone as cliente_phone, s.name as servico_name, st.name as profissional_name
       FROM agendamentos b LEFT JOIN clientes c ON c.id = b.cliente_id AND c.tenant_id = b.tenant_id
       LEFT JOIN servicos s ON s.id = b.servico_id AND s.tenant_id = b.tenant_id LEFT JOIN profissionais st ON st.id = b.profissional_id AND st.tenant_id = b.tenant_id
       WHERE b.tenant_id = ? AND b.cliente_id = ? ORDER BY b.scheduled_date DESC, b.start_time DESC`,
      [tenant, clienteId],
    );
  } else {
    rows = await query(
      `SELECT b.*, c.name as cliente_name, c.phone as cliente_phone, s.name as servico_name, st.name as profissional_name
       FROM agendamentos b LEFT JOIN clientes c ON c.id = b.cliente_id AND c.tenant_id = b.tenant_id
       LEFT JOIN servicos s ON s.id = b.servico_id AND s.tenant_id = b.tenant_id LEFT JOIN profissionais st ON st.id = b.profissional_id AND st.tenant_id = b.tenant_id
       WHERE b.tenant_id = ? ORDER BY b.scheduled_date DESC, b.start_time DESC LIMIT 200`,
      [tenant],
    );
  }
  if (status) rows = rows.filter((r: { status: string }) => r.status === status);
  return c.json({ agendamentos: rows });
});

ownerRoutes.get("/api/owner/agendamentos/:id", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const booking = await getBooking(tenant, Number(c.req.param("id")));
  if (!booking) return c.json({ error: "Agendamento não encontrado." }, 404);
  const produtos = await query(
    `SELECT ap.*, p.name as produto_name FROM agendamento_produtos ap
     LEFT JOIN produtos p ON p.id = ap.produto_id AND p.tenant_id = ap.tenant_id WHERE ap.tenant_id = ? AND ap.agendamento_id = ?`,
    [tenant, booking.id],
  );
  return c.json({ ...booking, produtos });
});

ownerRoutes.post("/api/owner/agendamentos", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as {
    nome?: string; telefone?: string; email?: string; servico_id?: number;
    profissional_id?: number; data?: string; hora?: string; observacoes?: string;
  } | null;
  if (!body) return c.json({ error: "Dados inválidos." }, 400);
  const result = await createBooking(
    {
      tenant,
      nome: body.nome ?? "",
      telefone: body.telefone ?? "",
      email: body.email ?? "",
      servicoId: Number(body.servico_id ?? 0),
      profissionalId: Number(body.profissional_id ?? 0),
      data: String(body.data ?? ""),
      hora: String(body.hora ?? ""),
      observacoes: body.observacoes ?? "",
      termoAceito: true,
      origem: "painel",
    },
    (c.env ?? {}) as Record<string, unknown>,
  );
  if (!result.ok) return c.json({ error: result.error }, (result.status === 409 ? 409 : 400));
  const settings = await getSettings(tenant);
  const shopName = await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined);
  const apt = await carregarAgendamentoFila(tenant, result.bookingId!);
  if (apt) await gerarFilaParaAgendamento(tenant, shopName, apt, settings.lembrete_janelas);
  return c.json({ ok: true, identifier: result.identifier, lista_espera: result.listaEspera }, 201);
});

ownerRoutes.patch("/api/owner/agendamentos/:id/status", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const id = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as { status?: string; forma_pagamento?: string } | null;
  const to = String(body?.status ?? "");
  const booking = await getBooking(tenant, id);
  if (!booking) return c.json({ error: "Agendamento não encontrado." }, 404);
  if (!canTransition(booking.status, to)) {
    return c.json({ error: `Não dá para mudar de ${booking.status} para ${to}.` }, 400);
  }
  if (to === "concluido") {
    const forma = String(body?.forma_pagamento ?? "").trim();
    if (!forma) return c.json({ error: "Informe a forma de pagamento para concluir." }, 400);
    const profissional = await get<{ comissao_percent: number }>(
      "SELECT comissao_percent FROM profissionais WHERE id = ? AND tenant_id = ?",
      [booking.profissional_id, tenant],
    );
    const comissao = calcularComissao(booking.total, profissional?.comissao_percent ?? 0);
    await run(
      "UPDATE agendamentos SET status = 'concluido', forma_pagamento = ?, comissao_valor = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?",
      [forma, comissao, id, tenant],
    );
    await cancelarFilaPendente(tenant, id);
  } else if (to === "agendado" && booking.status === "lista_espera") {
    // Sair da lista de espera é entrar na agenda: confere a vaga e o teto do
    // plano grátis e conta no mês, como um agendamento novo.
    const servico = await get<{ capacidade: number }>(
      "SELECT capacidade FROM servicos WHERE id = ? AND tenant_id = ?", [booking.servico_id, tenant],
    );
    const ocupadas = await vagasOcupadas(tenant, booking.servico_id, booking.profissional_id, booking.scheduled_date, booking.start_time);
    if (ocupadas >= (servico?.capacidade ?? 0)) return c.json({ error: "Sem vaga neste horário." }, 409);
    // Já contado no mês (voltou para a espera e sai de novo): não conta de
    // novo nem esbarra no teto que ele mesmo ajudou a encher.
    const jaContado = await get<{ agendamento_id: number }>(
      "SELECT agendamento_id FROM uso_mensal_item WHERE tenant_id = ? AND agendamento_id = ?", [tenant, id],
    );
    if (!jaContado) {
      const permitido = await podeMarcarAgendamento(tenant);
      if (!permitido.ok) return c.json({ error: permitido.error }, 403);
    }
    const saiu = await run(
      `UPDATE agendamentos SET status = 'agendado', updated_at = datetime('now')
       WHERE id = ? AND tenant_id = ? AND status = 'lista_espera' AND ${SQL_TEM_VAGA}`,
      [id, tenant, tenant, booking.servico_id, booking.profissional_id, booking.scheduled_date, booking.start_time, id, servico?.capacidade ?? 0],
    );
    if (!saiu.changes) return c.json({ error: "Sem vaga neste horário." }, 409);
    await registrarAgendamentoNaAgenda(tenant, id);
  } else if (to === "cancelado") {
    await cancelBooking(tenant, id);
    await cancelarFilaPendente(tenant, id);
    await promoverListaEspera(tenant, booking.servico_id, booking.profissional_id, booking.scheduled_date, booking.start_time);
  } else {
    await run(
      "UPDATE agendamentos SET status = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?",
      [to, id, tenant],
    );
  }
  const updated = await getBooking(tenant, id);
  return c.json({ ok: true, booking: updated });
});

ownerRoutes.post("/api/owner/agendamentos/:id/sinal-confirmado", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const id = Number(c.req.param("id"));
  const booking = await getBooking(tenant, id);
  if (!booking) return c.json({ error: "Agendamento não encontrado." }, 404);
  if (booking.sinal_status !== "pendente") {
    return c.json({ error: "Este agendamento não tem sinal pendente." }, 400);
  }
  await run(
    "UPDATE agendamentos SET sinal_status = 'confirmado', updated_at = datetime('now') WHERE id = ? AND tenant_id = ?",
    [id, tenant],
  );
  return c.json({ ok: true });
});

/**
 * Usa um crédito de pacote do cliente neste agendamento. O agendamento pela
 * agenda pública nunca gasta crédito sozinho (quem agenda só informa o
 * telefone, que qualquer um pode digitar): a dona aplica aqui, no painel.
 */
ownerRoutes.post("/api/owner/agendamentos/:id/usar-pacote", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const id = Number(c.req.param("id"));
  const booking = await getBooking(tenant, id);
  if (!booking) return c.json({ error: "Agendamento não encontrado." }, 404);
  if (booking.credito_origem === "pacote") return c.json({ error: "Este agendamento já usa crédito de pacote." }, 400);
  if (booking.status === "cancelado" || booking.status === "concluido" || booking.status === "lista_espera") {
    return c.json({ error: "Só dá para usar o pacote num agendamento marcado." }, 400);
  }
  const pacote = await pacoteComCredito(tenant, booking.cliente_id, todayISO());
  if (!pacote) return c.json({ error: "Este cliente não tem pacote com crédito." }, 409);
  // Primeiro marca o agendamento, numa instrução que só vale uma vez (dois
  // cliques ao mesmo tempo: só um passa); depois debita, só com saldo.
  const marcado = await run(
    `UPDATE agendamentos SET credito_origem = 'pacote', updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ? AND credito_origem <> 'pacote' AND status NOT IN ('cancelado', 'concluido', 'lista_espera')`,
    [id, tenant],
  );
  if (!marcado.changes) return c.json({ error: "Este agendamento já usa crédito de pacote." }, 400);
  const gasto = await run(
    "UPDATE pacotes_clientes SET creditos_restantes = creditos_restantes - 1 WHERE id = ? AND tenant_id = ? AND creditos_restantes > 0",
    [pacote.id, tenant],
  );
  if (!gasto.changes) {
    await run(
      "UPDATE agendamentos SET credito_origem = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?",
      [booking.credito_origem, id, tenant],
    );
    return c.json({ error: "Este cliente não tem pacote com crédito." }, 409);
  }
  await run(
    "UPDATE agendamentos SET total = 0, sinal_valor = 0, sinal_status = 'isento', sinal_pix = '', updated_at = datetime('now') WHERE id = ? AND tenant_id = ?",
    [id, tenant],
  );
  return c.json({ ok: true, booking: await getBooking(tenant, id) });
});

ownerRoutes.post("/api/owner/agendamentos/:id/produtos", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  if (!planoPago(await lerPlano(tenant))) return c.json({ error: MSG_PRODUTOS }, 403);
  const id = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as {
    produto_id?: number; quantidade?: number; forma_pagamento?: string;
  } | null;
  const produtoId = Number(body?.produto_id ?? 0);
  const quantidade = Number(body?.quantidade ?? 1);
  const forma = String(body?.forma_pagamento ?? "").trim();
  if (!Number.isInteger(produtoId) || produtoId <= 0) return c.json({ error: "Escolha o produto." }, 400);
  if (!Number.isInteger(quantidade) || quantidade <= 0) return c.json({ error: "Quantidade inválida." }, 400);
  if (!forma) return c.json({ error: "Informe a forma de pagamento." }, 400);
  const booking = await getBooking(tenant, id);
  if (!booking) return c.json({ error: "Agendamento não encontrado." }, 404);
  const produto = await get<{ id: number; price: number; stock: number }>(
    "SELECT id, price, stock FROM produtos WHERE id = ? AND tenant_id = ?", [produtoId, tenant],
  );
  if (!produto) return c.json({ error: "Produto não encontrado." }, 404);
  if (produto.stock < quantidade) return c.json({ error: "Estoque insuficiente." }, 409);
  await run(
    "UPDATE produtos SET stock = stock - ? WHERE id = ? AND tenant_id = ?",
    [quantidade, produtoId, tenant],
  );
  await run(
    "INSERT INTO agendamento_produtos (tenant_id, agendamento_id, produto_id, quantidade, preco_unitario, forma_pagamento) VALUES (?, ?, ?, ?, ?, ?)",
    [tenant, id, produtoId, quantidade, produto.price, forma],
  );
  return c.json({ ok: true }, 201);
});

/* ---------- Cadastros ---------- */

function crud(table: string, cols: string[], required: string[], defaults: Record<string, unknown> = {}, escreverPago = false) {
  const r = new Hono();
  r.get("/", async (c) => {
    if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
    await ensureSeeded();
    const tenant = tenantId(c);
    const rows = await query(`SELECT * FROM ${table} WHERE tenant_id = ? ORDER BY id`, [tenant]);
    return c.json({ [table]: rows });
  });
  r.post("/", async (c) => {
    if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
    const tenant = tenantId(c);
    if (escreverPago && !planoPago(await lerPlano(tenant))) return c.json({ error: MSG_PRODUTOS }, 403);
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body) return c.json({ error: "Dados inválidos." }, 400);
    for (const col of required) {
      if (body[col] === undefined || body[col] === null || String(body[col]).trim() === "") {
        return c.json({ error: `Informe ${col}.` }, 400);
      }
    }
    const values = cols.map((col) => body[col] ?? defaults[col] ?? null);
    const res = await run(
      `INSERT INTO ${table} (tenant_id, ${cols.join(", ")}) VALUES (?, ${cols.map(() => "?").join(", ")})`,
      [tenant, ...values],
    );
    return c.json({ ok: true, id: Number(res.lastInsertRowid) }, 201);
  });
  r.put("/:id", async (c) => {
    if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
    const tenant = tenantId(c);
    if (escreverPago && !planoPago(await lerPlano(tenant))) return c.json({ error: MSG_PRODUTOS }, 403);
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body) return c.json({ error: "Dados inválidos." }, 400);
    const sets = cols.filter((col) => body[col] !== undefined).map((col) => `${col} = ?`);
    if (sets.length === 0) return c.json({ error: "Nada para atualizar." }, 400);
    const values = cols.filter((col) => body[col] !== undefined).map((col) => body[col]);
    await run(
      `UPDATE ${table} SET ${sets.join(", ")}, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`,
      [...values, Number(c.req.param("id")), tenant],
    );
    return c.json({ ok: true });
  });
  r.delete("/:id", async (c) => {
    if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
    const tenant = tenantId(c);
    if (escreverPago && !planoPago(await lerPlano(tenant))) return c.json({ error: MSG_PRODUTOS }, 403);
    await run(`DELETE FROM ${table} WHERE id = ? AND tenant_id = ?`, [Number(c.req.param("id")), tenant]);
    return c.json({ ok: true });
  });
  return r;
}

ownerRoutes.route("/api/owner/clientes", crud("clientes", ["name", "email", "phone", "nao_receber_whatsapp"], ["name", "phone"], { email: "", nao_receber_whatsapp: 0 }));
ownerRoutes.route("/api/owner/profissionais", crud("profissionais", ["name", "email", "title", "color", "comissao_percent"], ["name"], { email: "", title: "", color: "#12663D", comissao_percent: 0 }));
ownerRoutes.route("/api/owner/servicos", crud("servicos", ["name", "description", "duration", "price", "capacidade", "color", "category"], ["name"], { description: "", color: "#12663D", category: "serviço" }));
ownerRoutes.route("/api/owner/produtos", crud("produtos", ["name", "brand", "category", "price", "cost", "stock"], ["name"], { brand: "", category: "", price: 0, cost: 0, stock: 0 }, true));
ownerRoutes.route("/api/owner/pacotes", crud("pacotes", ["nome", "servicos_inclusos", "preco", "validade_dias", "ativo"], ["nome"], { preco: 0, validade_dias: 30, ativo: 1 }));

/* ---------- Pacotes do cliente ---------- */

ownerRoutes.post("/api/owner/clientes/:id/pacote", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const clienteId = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as { pacote_id?: number; forma_pagamento?: string } | null;
  const pacoteId = Number(body?.pacote_id ?? 0);
  const forma = String(body?.forma_pagamento ?? "").trim();
  if (!Number.isInteger(pacoteId) || pacoteId <= 0) return c.json({ error: "Escolha o pacote." }, 400);
  if (!forma) return c.json({ error: "Informe a forma de pagamento." }, 400);
  const cliente = await get<{ id: number }>("SELECT id FROM clientes WHERE id = ? AND tenant_id = ?", [clienteId, tenant]);
  if (!cliente) return c.json({ error: "Cliente não encontrado." }, 404);
  const pacote = await get<{ id: number; servicos_inclusos: number; validade_dias: number }>(
    "SELECT id, servicos_inclusos, validade_dias FROM pacotes WHERE id = ? AND tenant_id = ?", [pacoteId, tenant],
  );
  if (!pacote) return c.json({ error: "Pacote não encontrado." }, 404);
  const hoje = todayISO();
  const valido = new Date(Date.now() + pacote.validade_dias * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  await run(
    "INSERT INTO pacotes_clientes (tenant_id, cliente_id, pacote_id, creditos_restantes, comprado_em, valido_ate, forma_pagamento) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [tenant, clienteId, pacoteId, pacote.servicos_inclusos, hoje, valido, forma],
  );
  return c.json({ ok: true }, 201);
});

ownerRoutes.get("/api/owner/clientes/:id/pacotes", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const rows = await query(
    `SELECT pa.*, p.nome as pacote_nome FROM pacotes_clientes pa
     LEFT JOIN pacotes p ON p.id = pa.pacote_id AND p.tenant_id = pa.tenant_id
     WHERE pa.tenant_id = ? AND pa.cliente_id = ? ORDER BY pa.comprado_em DESC`,
    [tenant, Number(c.req.param("id"))],
  );
  return c.json({ pacotes: rows });
});

ownerRoutes.post("/api/owner/clientes/:id/opt-out", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const clienteId = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as { nao_receber_whatsapp?: boolean } | null;
  await run(
    "UPDATE clientes SET nao_receber_whatsapp = ? WHERE id = ? AND tenant_id = ?",
    [body?.nao_receber_whatsapp ? 1 : 0, clienteId, tenant],
  );
  return c.json({ ok: true });
});
