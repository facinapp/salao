/**
 * Plano do salão. Um único lugar para teto, carência e propostas de preço.
 * Preço é proposta: nada aqui cobra a dona.
 *
 * A métrica é o agendamento que entrou na agenda. Lista de espera não conta.
 * Conta uma vez por agendamento, no mês de America/Sao_Paulo em que entrou.
 */
import { get, query, run } from "../db.ts";

export const PLG = {
  tetoAgendamentosGratis: 30,
  carenciaHoras: 72,
  usuariosInclusos: 1,
  propostaPagoMensal: 39.9,
  propostaAnualMensal: 31.9,
  propostaEquipeMensal: 79.9,
  propostaEquipeAnualMensal: 63.9,
  propostaEquipeAteProfissionais: 5,
  propostaUsuarioExtraMensal: 9.9,
  propostaSegundaUnidadeMensal: 19.9,
} as const;

export const MSG_TETO = "O plano grátis deste mês chegou a 30 agendamentos e as 72 horas seguintes já passaram. Horário marcado, caixa do dia e consultas continuam. Para marcar um horário novo, peça a ativação manual do plano pago. Ainda não há cobrança.";
export const MSG_RELATORIO = "O resumo por período, por profissional e por serviço faz parte do plano pago. O caixa de um dia continua aberto.";
export const MSG_CAIXA_PERIODO = "O fechamento de vários dias e a comissão detalhada fazem parte do plano pago. O caixa de um dia continua aberto.";
export const MSG_PRODUTOS = "A venda no balcão, com estoque, faz parte do plano pago. O que já está cadastrado continua visível.";
export const MSG_LISTA = "A lista de espera que entra sozinha na agenda faz parte do plano pago.";

export interface PlanoRow {
  tenant_id: string;
  plano: string;
  ativado_em: string;
  origem: string;
  usuarios_extras: number;
  unidades_extras: number;
  carencia_mes: string;
  carencia_aberta_em: string;
  carencia_ate: string;
}

export interface EstadoPlano {
  plano: "gratis" | "pago";
  mes: string;
  usados: number;
  teto: number | null;
  emCarencia: boolean;
  bloqueiaNovo: boolean;
  carenciaAte: string | null;
  mostrarMarca: boolean;
  usuariosInclusos: number;
  usuariosExtras: number;
  unidadesExtras: number;
  aviso: string | null;
  propostas: {
    pagoMensal: number;
    anualMensal: number;
    equipeMensal: number;
    equipeAnualMensal: number;
    equipeAteProfissionais: number;
    usuarioExtraMensal: number;
    segundaUnidadeMensal: number;
    cobrancaAtiva: false;
  };
}

export function mesSaoPaulo(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "0000";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  return `${year}-${month}`;
}

function quandoSP(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

const PLG_TABELAS = [
  "CREATE TABLE IF NOT EXISTS tenant_plano (tenant_id TEXT PRIMARY KEY, plano TEXT NOT NULL DEFAULT 'gratis', ativado_em TEXT NOT NULL DEFAULT '', origem TEXT NOT NULL DEFAULT 'manual', usuarios_extras INTEGER NOT NULL DEFAULT 0, unidades_extras INTEGER NOT NULL DEFAULT 0, carencia_mes TEXT NOT NULL DEFAULT '', carencia_aberta_em TEXT NOT NULL DEFAULT '', carencia_ate TEXT NOT NULL DEFAULT '', updated_at TEXT DEFAULT (datetime('now')))",
  "CREATE TABLE IF NOT EXISTS uso_mensal (tenant_id TEXT NOT NULL, mes TEXT NOT NULL, agendamentos INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (tenant_id, mes))",
  "CREATE TABLE IF NOT EXISTS uso_mensal_item (tenant_id TEXT NOT NULL, agendamento_id INTEGER NOT NULL, mes TEXT NOT NULL, PRIMARY KEY (tenant_id, agendamento_id))",
  "CREATE INDEX IF NOT EXISTS idx_uso_mensal_item_mes ON uso_mensal_item(tenant_id, mes)",
];

export async function ensurePlgSchema(): Promise<void> {
  for (const sql of PLG_TABELAS) await run(sql);
}

export async function lerPlano(tenant: string): Promise<PlanoRow> {
  await run(
    "INSERT OR IGNORE INTO tenant_plano (tenant_id, plano, origem) VALUES (?, 'gratis', 'manual')",
    [tenant],
  );
  const row = await get<PlanoRow>(
    `SELECT tenant_id, plano, ativado_em, origem, usuarios_extras, unidades_extras,
            carencia_mes, carencia_aberta_em, carencia_ate
     FROM tenant_plano WHERE tenant_id = ?`,
    [tenant],
  );
  return row ?? {
    tenant_id: tenant,
    plano: "gratis",
    ativado_em: "",
    origem: "manual",
    usuarios_extras: 0,
    unidades_extras: 0,
    carencia_mes: "",
    carencia_aberta_em: "",
    carencia_ate: "",
  };
}

export function planoPago(row: PlanoRow): boolean {
  return row.plano === "pago";
}

async function lerUso(tenant: string, mes: string): Promise<number> {
  const row = await get<{ agendamentos: number }>(
    "SELECT agendamentos FROM uso_mensal WHERE tenant_id = ? AND mes = ?",
    [tenant, mes],
  );
  return row?.agendamentos ?? 0;
}

export async function estadoPlano(tenant: string, now: Date = new Date()): Promise<EstadoPlano> {
  const row = await lerPlano(tenant);
  const mes = mesSaoPaulo(now);
  const usados = await lerUso(tenant, mes);
  const pago = planoPago(row);
  const teto = pago ? null : PLG.tetoAgendamentosGratis;
  const desteMes = row.carencia_mes === mes && row.carencia_ate !== "";
  const ateMs = desteMes ? Date.parse(row.carencia_ate) : NaN;
  const emCarencia = !pago && usados >= PLG.tetoAgendamentosGratis && Number.isFinite(ateMs) && now.getTime() < ateMs;
  const bloqueiaNovo = !pago && usados >= PLG.tetoAgendamentosGratis && Number.isFinite(ateMs) && now.getTime() >= ateMs;
  let aviso: string | null = null;
  if (emCarencia) {
    aviso = `Este mês já tem ${PLG.tetoAgendamentosGratis} agendamentos no plano grátis. Até ${quandoSP(row.carencia_ate)} ainda dá para marcar horário novo. Depois disso, a agenda que já existe continua e horário novo espera o plano pago.`;
  } else if (bloqueiaNovo) {
    aviso = MSG_TETO;
  }
  return {
    plano: pago ? "pago" : "gratis",
    mes,
    usados,
    teto,
    emCarencia,
    bloqueiaNovo,
    carenciaAte: desteMes ? row.carencia_ate : null,
    mostrarMarca: !pago,
    usuariosInclusos: PLG.usuariosInclusos,
    usuariosExtras: pago ? row.usuarios_extras : 0,
    unidadesExtras: pago ? row.unidades_extras : 0,
    aviso,
    propostas: {
      pagoMensal: PLG.propostaPagoMensal,
      anualMensal: PLG.propostaAnualMensal,
      equipeMensal: PLG.propostaEquipeMensal,
      equipeAnualMensal: PLG.propostaEquipeAnualMensal,
      equipeAteProfissionais: PLG.propostaEquipeAteProfissionais,
      usuarioExtraMensal: PLG.propostaUsuarioExtraMensal,
      segundaUnidadeMensal: PLG.propostaSegundaUnidadeMensal,
      cobrancaAtiva: false,
    },
  };
}

/** Horário novo na agenda. Lista de espera não passa por aqui. */
export async function podeMarcarAgendamento(
  tenant: string,
  now: Date = new Date(),
): Promise<{ ok: true } | { ok: false; error: string }> {
  const estado = await estadoPlano(tenant, now);
  if (estado.bloqueiaNovo) return { ok: false, error: MSG_TETO };
  return { ok: true };
}

/**
 * Conta o agendamento que entrou na agenda. Uma vez por id.
 * No grátis, ao atingir o teto, abre as 72 horas se este mês ainda não abriu.
 */
export async function registrarAgendamentoNaAgenda(
  tenant: string,
  agendamentoId: number,
  now: Date = new Date(),
): Promise<void> {
  if (!Number.isInteger(agendamentoId) || agendamentoId <= 0) return;
  const mes = mesSaoPaulo(now);
  const inserted = await run(
    "INSERT OR IGNORE INTO uso_mensal_item (tenant_id, agendamento_id, mes) VALUES (?, ?, ?)",
    [tenant, agendamentoId, mes],
  );
  if ((inserted.changes ?? 0) < 1) return;
  await run(
    `INSERT INTO uso_mensal (tenant_id, mes, agendamentos) VALUES (?, ?, 1)
     ON CONFLICT(tenant_id, mes) DO UPDATE SET agendamentos = agendamentos + 1`,
    [tenant, mes],
  );
  const row = await lerPlano(tenant);
  if (planoPago(row)) return;
  const usados = await lerUso(tenant, mes);
  if (usados < PLG.tetoAgendamentosGratis) return;
  if (row.carencia_mes === mes && row.carencia_ate) return;
  const aberta = now.toISOString();
  const ate = new Date(now.getTime() + PLG.carenciaHoras * 60 * 60 * 1000).toISOString();
  await run(
    `UPDATE tenant_plano
     SET carencia_mes = ?, carencia_aberta_em = ?, carencia_ate = ?, updated_at = datetime('now')
     WHERE tenant_id = ?`,
    [mes, aberta, ate, tenant],
  );
}

export async function mostrarMarca(tenant: string): Promise<boolean> {
  const row = await lerPlano(tenant).catch(() => null);
  if (!row) return true;
  return !planoPago(row);
}

export async function definirPlanoManual(
  tenant: string,
  input: { plano?: string; usuariosExtras?: number; unidadesExtras?: number },
  now: Date = new Date(),
): Promise<{ ok: true; estado: EstadoPlano } | { ok: false; error: string }> {
  const atual = await lerPlano(tenant);
  const plano = input.plano === undefined ? atual.plano : input.plano;
  if (plano !== "gratis" && plano !== "pago") return { ok: false, error: "Plano inválido. Use grátis ou pago." };
  let usuarios = input.usuariosExtras === undefined ? atual.usuarios_extras : input.usuariosExtras;
  let unidades = input.unidadesExtras === undefined ? atual.unidades_extras : input.unidadesExtras;
  if (!Number.isInteger(usuarios) || usuarios < 0 || usuarios > 30) {
    return { ok: false, error: "Informe os acessos extras entre 0 e 30." };
  }
  if (!Number.isInteger(unidades) || unidades < 0 || unidades > 1) {
    return { ok: false, error: "A segunda unidade é 0 ou 1." };
  }
  const virouPago = plano === "pago" && atual.plano !== "pago";
  const ativado = virouPago ? now.toISOString() : atual.ativado_em;
  await run(
    `UPDATE tenant_plano
     SET plano = ?, ativado_em = ?, origem = 'manual', usuarios_extras = ?, unidades_extras = ?, updated_at = datetime('now')
     WHERE tenant_id = ?`,
    [plano, ativado, usuarios, unidades, tenant],
  );
  return { ok: true, estado: await estadoPlano(tenant, now) };
}

export interface Fatia {
  nome: string;
  receita: number;
  atendimentos: number;
}

export async function relatorioPeriodo(
  tenant: string,
  de: string,
  ate: string,
): Promise<{ receita: number; porProfissional: Fatia[]; porServico: Fatia[] }> {
  const porProfissional = await query<{ nome: string; receita: number; atendimentos: number }>(
    `SELECT COALESCE(st.name, 'Sem profissional') as nome,
            ROUND(SUM(b.total), 2) as receita,
            COUNT(*) as atendimentos
     FROM agendamentos b
     LEFT JOIN profissionais st ON st.id = b.profissional_id AND st.tenant_id = b.tenant_id
     WHERE b.tenant_id = ? AND b.status = 'concluido' AND b.scheduled_date >= ? AND b.scheduled_date <= ?
     GROUP BY b.profissional_id
     ORDER BY receita DESC`,
    [tenant, de, ate],
  );
  const porServico = await query<{ nome: string; receita: number; atendimentos: number }>(
    `SELECT COALESCE(s.name, 'Serviço') as nome,
            ROUND(SUM(b.total), 2) as receita,
            COUNT(*) as atendimentos
     FROM agendamentos b
     LEFT JOIN servicos s ON s.id = b.servico_id AND s.tenant_id = b.tenant_id
     WHERE b.tenant_id = ? AND b.status = 'concluido' AND b.scheduled_date >= ? AND b.scheduled_date <= ?
     GROUP BY b.servico_id
     ORDER BY receita DESC`,
    [tenant, de, ate],
  );
  const receita = Math.round(porProfissional.reduce((s, r) => s + Number(r.receita), 0) * 100) / 100;
  return { receita, porProfissional, porServico };
}
