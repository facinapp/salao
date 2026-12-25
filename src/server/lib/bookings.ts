/**
 * Agendamentos — máquina de status, caixa do dia e comissões.
 *
 * Status: agendado -> confirmado -> concluido.
 *          agendado -> lista_espera -> agendado (vaga abriu).
 *          agendado/confirmado/lista_espera -> cancelado.
 * Concluir exige forma de pagamento e trava a comissão do profissional.
 * Cancelar devolve o crédito do pacote.
 */
import { get, query, run } from "../db.ts";
import { formatBRL } from "../../shared/format.ts";
import { parseLocalISO, janelaVencida } from "./lembretes.ts";

export interface BookingRow {
  id: number;
  identifier: string;
  cliente_id: number;
  servico_id: number;
  profissional_id: number;
  scheduled_date: string;
  start_time: string;
  end_time: string;
  status: string;
  origem: string;
  observacoes: string;
  termo_aceito: number;
  total: number;
  forma_pagamento: string;
  comissao_valor: number;
  credito_origem: string;
  sinal_valor: number;
  sinal_status: string;
  cliente_name: string;
  cliente_phone: string;
  servico_name: string;
  profissional_name: string;
}

export const BOOKING_STATUSES = [
  "agendado", "confirmado", "concluido", "cancelado", "lista_espera",
] as const;

export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export const STATUS_LABELS: Record<BookingStatus, string> = {
  agendado: "Agendado",
  confirmado: "Confirmado",
  concluido: "Concluído",
  cancelado: "Cancelado",
  lista_espera: "Lista de espera",
};

export function statusLabel(status: string): string {
  return STATUS_LABELS[status as BookingStatus] ?? status;
}

/** Transições permitidas de status. */
export const ALLOWED_TRANSITIONS: Record<BookingStatus, BookingStatus[]> = {
  agendado: ["confirmado", "cancelado", "lista_espera"],
  confirmado: ["concluido", "cancelado"],
  concluido: [],
  cancelado: [],
  lista_espera: ["agendado", "cancelado"],
};

export function canTransition(from: string, to: string): boolean {
  const allowed = ALLOWED_TRANSITIONS[from as BookingStatus];
  return allowed ? (allowed as string[]).includes(to) : false;
}

const BOOKING_SELECT = `
  SELECT b.*, c.name as cliente_name, c.phone as cliente_phone,
         s.name as servico_name, st.name as profissional_name
  FROM agendamentos b
  LEFT JOIN clientes c ON c.id = b.cliente_id AND c.tenant_id = b.tenant_id
  LEFT JOIN servicos s ON s.id = b.servico_id AND s.tenant_id = b.tenant_id
  LEFT JOIN profissionais st ON st.id = b.profissional_id AND st.tenant_id = b.tenant_id
`;

export async function getBooking(tenant: string, id: number): Promise<BookingRow | null> {
  const row = await get<BookingRow>(
    `${BOOKING_SELECT} WHERE b.id = ? AND b.tenant_id = ?`,
    [id, tenant],
  );
  return row ?? null;
}

export async function getBookingByIdentifier(tenant: string, identifier: string): Promise<BookingRow | null> {
  const row = await get<BookingRow>(
    `${BOOKING_SELECT} WHERE b.identifier = ? AND b.tenant_id = ?`,
    [identifier, tenant],
  );
  return row ?? null;
}

export async function listBookingsForDate(tenant: string, dateISO: string): Promise<BookingRow[]> {
  return query<BookingRow>(
    `${BOOKING_SELECT} WHERE b.tenant_id = ? AND b.scheduled_date = ? ORDER BY b.start_time, b.id`,
    [tenant, dateISO],
  );
}

export async function listBookingsForCliente(tenant: string, clienteId: number): Promise<BookingRow[]> {
  return query<BookingRow>(
    `${BOOKING_SELECT} WHERE b.tenant_id = ? AND b.cliente_id = ? ORDER BY b.scheduled_date DESC, b.start_time DESC`,
    [tenant, clienteId],
  );
}

export interface CaixaRow {
  date: string;
  total: number;
  por_forma: Record<string, number>;
  comissao_por_profissional: Array<{ profissional_id: number; profissional_name: string; comissao: number; atendimentos: number }>;
  servicos: number;
  produtos: number;
  sinais: number;
}

/** Caixa do dia: agendamentos concluídos + produtos vendidos no dia. */
export async function caixaDoDia(tenant: string, dateISO: string): Promise<CaixaRow> {
  const concluidos = await query<{ total: number; forma_pagamento: string; profissional_id: number; profissional_name: string; comissao_valor: number }>(
    `SELECT b.total, b.forma_pagamento, b.profissional_id, COALESCE(st.name, '') as profissional_name, b.comissao_valor
     FROM agendamentos b LEFT JOIN profissionais st ON st.id = b.profissional_id AND st.tenant_id = b.tenant_id
     WHERE b.tenant_id = ? AND b.scheduled_date = ? AND b.status = 'concluido'`,
    [tenant, dateISO],
  );
  const produtos = await query<{ total: number; forma_pagamento: string }>(
    `SELECT (quantidade * preco_unitario) as total, forma_pagamento
     FROM agendamento_produtos WHERE tenant_id = ? AND substr(created_at, 1, 10) = ?`,
    [tenant, dateISO],
  );
  const sinais = await query<{ valor: number }>(
    `SELECT sinal_valor as valor FROM agendamentos
     WHERE tenant_id = ? AND scheduled_date = ? AND sinal_status = 'confirmado'`,
    [tenant, dateISO],
  );
  const porForma: Record<string, number> = {};
  const comissaoMap = new Map<number, { profissional_name: string; comissao: number; atendimentos: number }>();
  let total = 0;
  let servicos = 0;
  for (const row of concluidos) {
    const forma = row.forma_pagamento || "não informado";
    porForma[forma] = (porForma[forma] ?? 0) + row.total;
    total += row.total;
    servicos += 1;
    const entry = comissaoMap.get(row.profissional_id) ?? { profissional_name: row.profissional_name, comissao: 0, atendimentos: 0 };
    entry.comissao += row.comissao_valor;
    entry.atendimentos += 1;
    comissaoMap.set(row.profissional_id, entry);
  }
  let produtosTotal = 0;
  for (const row of produtos) {
    const forma = row.forma_pagamento || "não informado";
    porForma[forma] = (porForma[forma] ?? 0) + row.total;
    total += row.total;
    produtosTotal += 1;
  }
  let sinaisTotal = 0;
  for (const row of sinais) sinaisTotal += row.valor;
  return {
    date: dateISO,
    total: Math.round(total * 100) / 100,
    por_forma: Object.fromEntries(
      Object.entries(porForma).map(([k, v]) => [k, Math.round(v * 100) / 100]),
    ),
    comissao_por_profissional: [...comissaoMap.entries()].map(([id, v]) => ({
      profissional_id: id,
      profissional_name: v.profissional_name,
      comissao: Math.round(v.comissao * 100) / 100,
      atendimentos: v.atendimentos,
    })),
    servicos,
    produtos: produtosTotal,
    sinais: Math.round(sinaisTotal * 100) / 100,
  };
}

/** Fechamento de vários dias. Só o plano pago chega aqui. */
export async function caixaDoPeriodo(tenant: string, de: string, ate: string): Promise<CaixaRow & { de: string; ate: string }> {
  const concluidos = await query<{ total: number; forma_pagamento: string; profissional_id: number; profissional_name: string; comissao_valor: number }>(
    `SELECT b.total, b.forma_pagamento, b.profissional_id, COALESCE(st.name, '') as profissional_name, b.comissao_valor
     FROM agendamentos b LEFT JOIN profissionais st ON st.id = b.profissional_id AND st.tenant_id = b.tenant_id
     WHERE b.tenant_id = ? AND b.scheduled_date >= ? AND b.scheduled_date <= ? AND b.status = 'concluido'`,
    [tenant, de, ate],
  );
  const produtos = await query<{ total: number; forma_pagamento: string }>(
    `SELECT (quantidade * preco_unitario) as total, forma_pagamento
     FROM agendamento_produtos WHERE tenant_id = ? AND substr(created_at, 1, 10) >= ? AND substr(created_at, 1, 10) <= ?`,
    [tenant, de, ate],
  );
  const sinais = await query<{ valor: number }>(
    `SELECT sinal_valor as valor FROM agendamentos
     WHERE tenant_id = ? AND scheduled_date >= ? AND scheduled_date <= ? AND sinal_status = 'confirmado'`,
    [tenant, de, ate],
  );
  const porForma: Record<string, number> = {};
  const comissaoMap = new Map<number, { profissional_name: string; comissao: number; atendimentos: number }>();
  let total = 0;
  let servicos = 0;
  for (const row of concluidos) {
    const forma = row.forma_pagamento || "não informado";
    porForma[forma] = (porForma[forma] ?? 0) + row.total;
    total += row.total;
    servicos += 1;
    const entry = comissaoMap.get(row.profissional_id) ?? { profissional_name: row.profissional_name, comissao: 0, atendimentos: 0 };
    entry.comissao += row.comissao_valor;
    entry.atendimentos += 1;
    comissaoMap.set(row.profissional_id, entry);
  }
  let produtosTotal = 0;
  for (const row of produtos) {
    const forma = row.forma_pagamento || "não informado";
    porForma[forma] = (porForma[forma] ?? 0) + row.total;
    total += row.total;
    produtosTotal += 1;
  }
  let sinaisTotal = 0;
  for (const row of sinais) sinaisTotal += row.valor;
  return {
    date: de,
    de,
    ate,
    total: Math.round(total * 100) / 100,
    por_forma: Object.fromEntries(Object.entries(porForma).map(([k, v]) => [k, Math.round(v * 100) / 100])),
    comissao_por_profissional: [...comissaoMap.entries()].map(([id, v]) => ({
      profissional_id: id,
      profissional_name: v.profissional_name,
      comissao: Math.round(v.comissao * 100) / 100,
      atendimentos: v.atendimentos,
    })),
    servicos,
    produtos: produtosTotal,
    sinais: Math.round(sinaisTotal * 100) / 100,
  };
}

/** Comissão do profissional sobre o valor do servico, travada na conclusão. */
export function calcularComissao(total: number, comissaoPercent: number): number {
  return Math.round(total * (comissaoPercent / 100) * 100) / 100;
}

/** Resumo do dia para o painel: contagem por status + receita do dia. */
export async function resumoDoDia(tenant: string, dateISO: string): Promise<{
  date: string;
  total: number;
  por_status: Record<string, number>;
  receita: number;
  proximos: BookingRow[];
}> {
  const rows = await listBookingsForDate(tenant, dateISO);
  const porStatus: Record<string, number> = {};
  let receita = 0;
  for (const row of rows) {
    porStatus[row.status] = (porStatus[row.status] ?? 0) + 1;
    if (row.status === "concluido") receita += row.total;
  }
  const caixa = await caixaDoDia(tenant, dateISO);
  receita = caixa.total;
  return {
    date: dateISO,
    total: rows.length,
    por_status: porStatus,
    receita: Math.round(receita * 100) / 100,
    proximos: rows.filter((r) => r.status === "agendado" || r.status === "confirmado"),
  };
}

/** Quantas vagas ocupadas há num servico (profissional, data, hora). */
export async function vagasOcupadas(
  tenant: string, servicoId: number, profissionalId: number, dateISO: string, startTime: string,
): Promise<number> {
  const row = await get<{ count: number }>(
    `SELECT COUNT(*) as count FROM agendamentos
     WHERE tenant_id = ? AND servico_id = ? AND profissional_id = ? AND scheduled_date = ? AND start_time = ?
       AND status IN ('agendado', 'confirmado', 'concluido')`,
    [tenant, servicoId, profissionalId, dateISO, startTime],
  );
  return row?.count ?? 0;
}

/**
 * Pedaço de SQL que só deixa a instrução valer se o horário ainda tem vaga:
 * `(SELECT COUNT(*) ...) < capacidade`. Vai no WHERE do INSERT ... SELECT
 * ou do UPDATE, então conferir e gravar é uma instrução só: dois pedidos ao
 * mesmo tempo não passam os dois pela última vaga. Parâmetros, nesta ordem:
 * tenant, servico_id, profissional_id, data, hora, id a ignorar (0 = nenhum),
 * capacidade.
 */
export const SQL_TEM_VAGA = `(SELECT COUNT(*) FROM agendamentos
   WHERE tenant_id = ? AND servico_id = ? AND profissional_id = ? AND scheduled_date = ? AND start_time = ?
     AND status IN ('agendado', 'confirmado', 'concluido') AND id <> ?) < ?`;

/**
 * Promove o primeiro da lista de espera quando uma vaga abre (cancelamento
 * ou conclusão que libera lugar). Devolve o agendamento promovido, ou null.
 */
export async function promoverListaEspera(
  tenant: string, servicoId: number, profissionalId: number, dateISO: string, startTime: string,
): Promise<BookingRow | null> {
  const { lerPlano, planoPago, registrarAgendamentoNaAgenda } = await import("./plg.ts");
  const plano = await lerPlano(tenant);
  if (!planoPago(plano)) return null;
  const servico = await get<{ capacidade: number }>(
    "SELECT capacidade FROM servicos WHERE id = ? AND tenant_id = ?", [servicoId, tenant],
  );
  const capacidade = servico?.capacidade ?? 0;
  const ocupadas = await vagasOcupadas(tenant, servicoId, profissionalId, dateISO, startTime);
  if (ocupadas >= capacidade) return null;
  const proximo = await get<BookingRow>(
    `${BOOKING_SELECT} WHERE b.tenant_id = ? AND b.servico_id = ? AND b.profissional_id = ? AND b.scheduled_date = ? AND b.start_time = ? AND b.status = 'lista_espera' ORDER BY b.created_at ASC, b.id ASC`,
    [tenant, servicoId, profissionalId, dateISO, startTime],
  );
  if (!proximo) return null;
  const promovido = await run(
    `UPDATE agendamentos SET status = 'agendado', updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ? AND status = 'lista_espera' AND ${SQL_TEM_VAGA}`,
    [proximo.id, tenant, tenant, servicoId, profissionalId, dateISO, startTime, proximo.id, capacidade],
  );
  if (!promovido.changes) return null;
  await registrarAgendamentoNaAgenda(tenant, proximo.id);
  return { ...proximo, status: "agendado" };
}

/** Formata o caixa do dia em texto (para o painel). */
export function caixaResumoTexto(caixa: CaixaRow): string {
  const formas = Object.entries(caixa.por_forma)
    .map(([forma, valor]) => `${forma}: ${formatBRL(valor)}`)
    .join(", ");
  return `Caixa de ${caixa.date}: ${formatBRL(caixa.total)} (${caixa.servicos} servicos, ${caixa.produtos} produtos). ${formas}`;
}

export { parseLocalISO, janelaVencida };
