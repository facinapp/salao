/**
 * Rotas do dono — painel, PIN, agendamentos, cadastros, pacotes,
 * assinaturas, produtos e caixa.
 *
 * O PIN (setup/login/status) é público por necessidade; o resto passa
 * pela guarda do index.ts e exige login (Access, PIN ou modo piloto).
 * `requireOwnerStrict` vale para /api/owner/* quando o Access está
 * configurado: só o JWT do Access entra.
 */
import { Hono } from "hono";
import { get, query, run } from "../db.ts";
import { tenantId } from "../lib/tenancy.ts";
import { requireOwner, requireOwnerStrict, setupOwnerPin, loginOwnerPin, ownerHasPin, accessConfigured } from "../lib/auth.ts";
import { getSettings } from "../lib/settings.ts";
import { createBooking, cancelBooking } from "../lib/create-booking.ts";
import {
  getBooking, listBookingsForDate, caixaDoDia, resumoDoDia,
  canTransition, calcularComissao, promoverListaEspera,
} from "../lib/bookings.ts";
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

ownerRoutes.post("/api/owner/setup", async (c) => {
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { pin?: string } | null;
  const result = await setupOwnerPin(c, tenant, String(body?.pin ?? ""));
  if (!result.ok) {
    const status = result.error?.includes("já criado") ? 409 : 400;
    return c.json({ error: result.error }, status);
  }
  return c.json({ ok: true });
});

ownerRoutes.post("/api/owner/login", async (c) => {
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { pin?: string } | null;
  const result = await loginOwnerPin(c, tenant, String(body?.pin ?? ""));
  if (!result.ok) return c.json({ error: result.error }, 401);
  return c.json({ ok: true, token: result.token, tenant });
});

ownerRoutes.get("/api/owner/status", async (c) => {
  const tenant = tenantId(c);
  const hasPin = await ownerHasPin(c, tenant);
  return c.json({ tenant, hasPin, accessConfigured: accessConfigured(c) });
});

ownerRoutes.get("/api/owner/me", async (c) => {
  const owner = await requireOwnerStrict(c);
  if (!owner) return c.json({ error: "Login necessário." }, 401);
  return c.json({ tenant: owner.tenant, email: owner.email ?? null, iss: owner.iss ?? null });
});

/* ---------- Resumo e caixa ---------- */

ownerRoutes.get("/api/owner/resumo", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const data = c.req.query("data") ?? todayISO();
  const resumo = await resumoDoDia(tenant, data);
  const settings = await getSettings(tenant);
  return c.json({ ...resumo, shopName: settings.nome || (c.env?.FACIN_SHOP_NAME as string) || "Salão Piloto" });
});

ownerRoutes.get("/api/owner/caixa", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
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
       FROM agendamentos b LEFT JOIN clientes c ON c.id = b.cliente_id
       LEFT JOIN servicos s ON s.id = b.servico_id LEFT JOIN profissionais st ON st.id = b.profissional_id
       WHERE b.tenant_id = ? AND b.cliente_id = ? ORDER BY b.scheduled_date DESC, b.start_time DESC`,
      [tenant, clienteId],
    );
  } else {
    rows = await query(
      `SELECT b.*, c.name as cliente_name, c.phone as cliente_phone, s.name as servico_name, st.name as profissional_name
       FROM agendamentos b LEFT JOIN clientes c ON c.id = b.cliente_id
       LEFT JOIN servicos s ON s.id = b.servico_id LEFT JOIN profissionais st ON st.id = b.profissional_id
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
     LEFT JOIN produtos p ON p.id = ap.produto_id WHERE ap.tenant_id = ? AND ap.agendamento_id = ?`,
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
  if (!result.ok) return c.json({ error: result.error }, 400);
  const settings = await getSettings(tenant);
  const shopName = (c.env?.FACIN_SHOP_NAME as string) || settings.nome || "Salão Piloto";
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

ownerRoutes.post("/api/owner/agendamentos/:id/produtos", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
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

function crud(table: string, cols: string[], required: string[], defaults: Record<string, unknown> = {}) {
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
    await run(`DELETE FROM ${table} WHERE id = ? AND tenant_id = ?`, [Number(c.req.param("id")), tenant]);
    return c.json({ ok: true });
  });
  return r;
}

ownerRoutes.route("/api/owner/clientes", crud("clientes", ["name", "email", "phone", "nao_receber_whatsapp", "assinante", "assinatura_desde"], ["name", "phone"], { email: "", nao_receber_whatsapp: 0, assinante: 0, assinatura_desde: "" }));
ownerRoutes.route("/api/owner/profissionais", crud("profissionais", ["name", "email", "title", "color", "comissao_percent"], ["name"], { email: "", title: "", color: "#12663D", comissao_percent: 0 }));
ownerRoutes.route("/api/owner/servicos", crud("servicos", ["name", "description", "duration", "price", "capacidade", "color", "category"], ["name"], { description: "", color: "#12663D", category: "serviço" }));
ownerRoutes.route("/api/owner/produtos", crud("produtos", ["name", "brand", "category", "price", "cost", "stock"], ["name"], { brand: "", category: "", price: 0, cost: 0, stock: 0 }));
ownerRoutes.route("/api/owner/pacotes", crud("pacotes", ["nome", "servicos_inclusos", "preco", "validade_dias", "ativo"], ["nome"], { preco: 0, validade_dias: 30, ativo: 1 }));

/* ---------- Pacotes e assinaturas do cliente ---------- */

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
     LEFT JOIN pacotes p ON p.id = pa.pacote_id
     WHERE pa.tenant_id = ? AND pa.cliente_id = ? ORDER BY pa.comprado_em DESC`,
    [tenant, Number(c.req.param("id"))],
  );
  return c.json({ pacotes: rows });
});

ownerRoutes.post("/api/owner/clientes/:id/assinatura", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const clienteId = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as { servicos_mes?: number; preco_mensal?: number } | null;
  const servicosMes = Number(body?.servicos_mes ?? 0);
  const preco = Number(body?.preco_mensal ?? 0);
  if (!Number.isInteger(servicosMes) || servicosMes < 0) return c.json({ error: "Serviços por mês inválidas." }, 400);
  if (!(preco >= 0)) return c.json({ error: "Preço inválido." }, 400);
  const cliente = await get<{ id: number }>("SELECT id FROM clientes WHERE id = ? AND tenant_id = ?", [clienteId, tenant]);
  if (!cliente) return c.json({ error: "Cliente não encontrado." }, 404);
  await run(
    "UPDATE assinaturas SET ativa = 0 WHERE tenant_id = ? AND cliente_id = ?", [tenant, clienteId],
  );
  await run(
    "INSERT INTO assinaturas (tenant_id, cliente_id, servicos_mes, preco_mensal, inicio, ativa) VALUES (?, ?, ?, ?, ?, 1)",
    [tenant, clienteId, servicosMes, preco, todayISO()],
  );
  await run(
    "UPDATE clientes SET assinante = 1, assinatura_desde = ? WHERE id = ? AND tenant_id = ?",
    [todayISO(), clienteId, tenant],
  );
  return c.json({ ok: true }, 201);
});

ownerRoutes.get("/api/owner/clientes/:id/assinatura", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const row = await get(
    "SELECT * FROM assinaturas WHERE tenant_id = ? AND cliente_id = ? AND ativa = 1 ORDER BY inicio DESC LIMIT 1",
    [tenant, Number(c.req.param("id"))],
  );
  return c.json({ assinatura: row ?? null });
});

ownerRoutes.post("/api/owner/clientes/:id/assinatura-pagamento", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const clienteId = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as { mes?: string; valor?: number; forma_pagamento?: string } | null;
  const mes = String(body?.mes ?? "");
  const valor = Number(body?.valor ?? 0);
  const forma = String(body?.forma_pagamento ?? "").trim();
  if (!/^\d{4}-\d{2}$/.test(mes)) return c.json({ error: "Mês inválido (AAAA-MM)." }, 400);
  if (!(valor > 0)) return c.json({ error: "Valor inválido." }, 400);
  if (!forma) return c.json({ error: "Informe a forma de pagamento." }, 400);
  const cliente = await get<{ id: number }>("SELECT id FROM clientes WHERE id = ? AND tenant_id = ?", [clienteId, tenant]);
  if (!cliente) return c.json({ error: "Cliente não encontrado." }, 404);
  await run(
    "INSERT INTO assinatura_pagamentos (tenant_id, cliente_id, mes, valor, forma_pagamento) VALUES (?, ?, ?, ?, ?)",
    [tenant, clienteId, mes, valor, forma],
  );
  return c.json({ ok: true }, 201);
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
