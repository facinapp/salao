/**
 * Criação de agendamento — a regra de negócio central do salão.
 *
 * Valida: nome, telefone com DDD, servico, profissional, data e hora, termo de
 * responsabilidade aceito. Resolve o cliente pelo telefone (cria quando não
 * existe). Verifica capacidade do servico: turma cheia -> lista de espera.
 * Resolve o pagamento do servico, nesta ordem: crédito de pacote válido ->
 * avulso (preço do servico). Na agenda pública (`publico`) o crédito do
 * pacote nunca é gasto e o nome do cliente existente não muda. Sinal via
 * Pix conforme as configurações, na chave Pix do próprio salão (sem chave,
 * o agendamento segue com sinal_status=isento). FACIN_PIX_* do Worker só
 * vale para o tenant piloto.
 */
import { get, query, run } from "../db.ts";
import { digitsOnly, isValidDateBR, isValidTimeBR, isValidPhoneBR, minutesToTime } from "../../shared/format.ts";
import { nextBookingIdentifier } from "./identifiers.ts";
import { getSettings, horarioDoDia, isFolga, pixDaLoja, nomeDaLoja, type Settings } from "./settings.ts";
import { vagasOcupadas, SQL_TEM_VAGA } from "./bookings.ts";
import { calcularSinal } from "./retencao.ts";
import { buildPixPayload } from "../core/pix.ts";
import { podeMarcarAgendamento, registrarAgendamentoNaAgenda } from "./plg.ts";

export interface CreateBookingInput {
  tenant: string;
  nome: string;
  telefone: string;
  email?: string;
  servicoId: number;
  profissionalId: number;
  data: string;
  hora: string;
  observacoes?: string;
  termoAceito: boolean;
  origem?: string;
  /**
   * Agenda pública (sem login). Quem agenda só informa o telefone, que
   * qualquer um pode digitar: o agendamento não renomeia o cliente que já
   * existe e não gasta crédito do pacote dele (a dona aplica no painel).
   */
  publico?: boolean;
  /**
   * Limite de quem agenda (agenda pública): chamado só depois que o pedido
   * passou na validação (nome, telefone, serviço, dia, horário), para erro
   * de formulário não contar. Devolve 0 (segue) ou os segundos de espera.
   */
  limite?: () => Promise<number>;
}

export interface CreateBookingResult {
  ok: boolean;
  error?: string;
  /** Status HTTP sugerido para o erro (padrão 400). */
  status?: number;
  /** Segundos de espera quando o limite barrou (status 429). */
  espera?: number;
  bookingId?: number;
  identifier?: string;
  clienteId?: number;
  listaEspera?: boolean;
  creditoOrigem?: string;
  total?: number;
  sinalValor?: number;
  sinalPix?: string;
  pixPayload?: string;
}

interface ServicoRow {
  id: number;
  name: string;
  duration: number;
  price: number;
  capacidade: number;
}

interface ProfissionalRow {
  id: number;
  name: string;
  comissao_percent: number;
}

export function isPastDateTime(dateISO: string, timeHHMM: string, now: Date): boolean {
  const [y, m, d] = dateISO.split("-").map(Number);
  const [hh, mm] = timeHHMM.split(":").map(Number);
  const slot = new Date(y, m - 1, d, hh, mm, 0, 0);
  return slot.getTime() < now.getTime();
}

/** Pacote válido do cliente com créditos (o mais antigo primeiro). */
export async function pacoteComCredito(tenant: string, clienteId: number, hojeISO: string): Promise<{ id: number; creditos_restantes: number } | null> {
  const rows = await query<{ id: number; creditos_restantes: number }>(
    `SELECT id, creditos_restantes FROM pacotes_clientes
     WHERE tenant_id = ? AND cliente_id = ? AND creditos_restantes > 0 AND valido_ate >= ?
     ORDER BY comprado_em ASC, id ASC LIMIT 1`,
    [tenant, clienteId, hojeISO],
  );
  return rows[0] ?? null;
}

export async function createBooking(
  input: CreateBookingInput,
  env: Record<string, unknown>,
  now: Date = new Date(),
): Promise<CreateBookingResult> {
  const tenant = input.tenant;
  const nome = (input.nome ?? "").trim();
  const telefone = digitsOnly(input.telefone ?? "");
  if (nome.length < 2) return { ok: false, error: "Informe o nome completo." };
  if (!isValidPhoneBR(telefone)) return { ok: false, error: "Informe o telefone com DDD." };
  if (!input.termoAceito) return { ok: false, error: "É preciso aceitar o termo de responsabilidade." };
  if (!Number.isInteger(input.servicoId) || input.servicoId <= 0) return { ok: false, error: "Escolha o serviço." };
  if (!Number.isInteger(input.profissionalId) || input.profissionalId <= 0) return { ok: false, error: "Escolha o profissional." };
  if (!isValidDateBR(input.data)) return { ok: false, error: "Data inválida." };
  if (!isValidTimeBR(input.hora)) return { ok: false, error: "Hora inválida." };

  const servico = await get<ServicoRow>(
    "SELECT id, name, duration, price, capacidade FROM servicos WHERE id = ? AND tenant_id = ?",
    [input.servicoId, tenant],
  );
  if (!servico) return { ok: false, error: "Serviço não encontrado." };
  const profissional = await get<ProfissionalRow>(
    "SELECT id, name, comissao_percent FROM profissionais WHERE id = ? AND tenant_id = ?",
    [input.profissionalId, tenant],
  );
  if (!profissional) return { ok: false, error: "Profissional não encontrado." };

  const settings: Settings = await getSettings(tenant);
  const dia = horarioDoDia(settings, input.data);
  if (!dia) return { ok: false, error: "O salão não abre neste dia." };
  if (input.hora < dia.inicio || input.hora >= dia.fim) {
    return { ok: false, error: `Horário fora do funcionamento (${dia.inicio} às ${dia.fim}).` };
  }
  const fimHora = minutesToTime(
    Number(input.hora.slice(0, 2)) * 60 + Number(input.hora.slice(3, 5)) + servico.duration,
  );
  if (fimHora > dia.fim) return { ok: false, error: "O serviço termina depois do fechamento." };
  if (await isFolga(tenant, profissional.id, input.data)) {
    return { ok: false, error: "O profissional não atende neste dia." };
  }
  if (isPastDateTime(input.data, input.hora, now)) {
    return { ok: false, error: "Escolha um horário no futuro." };
  }
  const antecedenciaMs = settings.antecedencia_minima_min * 60 * 1000;
  const [y, m, d] = input.data.split("-").map(Number);
  const [hh, mm] = input.hora.split(":").map(Number);
  const slot = new Date(y, m - 1, d, hh, mm, 0, 0);
  if (slot.getTime() - now.getTime() < antecedenciaMs) {
    return { ok: false, error: `Agende com pelo menos ${settings.antecedencia_minima_min} min de antecedência.` };
  }
  if (input.limite) {
    const espera = await input.limite();
    if (espera > 0) return { ok: false, status: 429, espera };
  }

  let cliente = await get<{ id: number; name: string }>(
    "SELECT id, name FROM clientes WHERE tenant_id = ? AND phone = ?",
    [tenant, telefone],
  );
  if (!cliente) {
    const res = await run(
      "INSERT INTO clientes (tenant_id, name, email, phone) VALUES (?, ?, ?, ?)",
      [tenant, nome, (input.email ?? "").trim(), telefone],
    );
    cliente = { id: Number(res.lastInsertRowid), name: nome };
  } else if (!input.publico && cliente.name !== nome) {
    await run("UPDATE clientes SET name = ? WHERE id = ? AND tenant_id = ?", [nome, cliente.id, tenant]);
  }

  const ocupadas = await vagasOcupadas(tenant, servico.id, profissional.id, input.data, input.hora);
  const listaEspera = ocupadas >= servico.capacidade;
  if (!listaEspera) {
    const permitido = await podeMarcarAgendamento(tenant, now);
    if (!permitido.ok) return permitido;
  }

  const hojeISO = now.toISOString().slice(0, 10);
  let creditoOrigem = "avulso";
  let total = servico.price;
  let pacoteUsado: { id: number; creditos_restantes: number } | null = null;
  if (!listaEspera && !input.publico) {
    pacoteUsado = await pacoteComCredito(tenant, cliente.id, hojeISO);
    // Debita antes de gravar, numa instrução que só vale com saldo: dois
    // agendamentos ao mesmo tempo não gastam o mesmo último crédito.
    if (pacoteUsado) {
      const gasto = await run(
        "UPDATE pacotes_clientes SET creditos_restantes = creditos_restantes - 1 WHERE id = ? AND tenant_id = ? AND creditos_restantes > 0",
        [pacoteUsado.id, tenant],
      );
      if (!gasto.changes) pacoteUsado = null;
    }
    if (pacoteUsado) {
      creditoOrigem = "pacote";
      total = 0;
    }
  }

  const sinalValor = total > 0 ? calcularSinal(settings.sinal_tipo, settings.sinal_valor, total) : 0;
  const pix = sinalValor > 0 ? pixDaLoja(settings, tenant, env, await nomeDaLoja(tenant, settings, env)) : null;
  let sinalPix = "";
  let pixPayload = "";
  if (pix) {
    pixPayload = buildPixPayload({ chave: pix.chave, nome: pix.nome, cidade: pix.cidade, valor: sinalValor });
    sinalPix = pixPayload;
  }
  const sinalStatus = sinalValor <= 0 ? "isento" : pixPayload ? "pendente" : "isento";

  const identifier = await nextBookingIdentifier();
  const status = listaEspera ? "lista_espera" : "agendado";
  // Na agenda (não na espera), conferir a vaga e gravar é a mesma instrução:
  // dois pedidos no mesmo instante não ocupam a última vaga os dois.
  const res = await run(
    `INSERT INTO agendamentos (tenant_id, identifier, cliente_id, servico_id, profissional_id, scheduled_date, start_time, end_time, status, origem, observacoes, termo_aceito, total, credito_origem, sinal_valor, sinal_status, sinal_pix)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?
     WHERE ? = 'lista_espera' OR ${SQL_TEM_VAGA}`,
    [tenant, identifier, cliente.id, servico.id, profissional.id, input.data, input.hora, fimHora, status,
     input.origem ?? "agendamento_publico", (input.observacoes ?? "").trim(), total, creditoOrigem,
     sinalValor, sinalStatus, sinalPix,
     status, tenant, servico.id, profissional.id, input.data, input.hora, 0, servico.capacidade],
  );
  if (!res.changes) {
    if (pacoteUsado) {
      await run(
        "UPDATE pacotes_clientes SET creditos_restantes = creditos_restantes + 1 WHERE id = ? AND tenant_id = ?",
        [pacoteUsado.id, tenant],
      );
    }
    return { ok: false, status: 409, error: "Este horário acabou de ser ocupado. Escolha outro." };
  }
  const bookingId = Number(res.lastInsertRowid);
  if (!listaEspera) await registrarAgendamentoNaAgenda(tenant, bookingId, now);
  return {
    ok: true,
    bookingId,
    identifier,
    clienteId: cliente.id,
    listaEspera,
    creditoOrigem,
    total,
    sinalValor,
    sinalPix,
    pixPayload,
  };
}

/** Cancela um agendamento e devolve o crédito do pacote. */
export async function cancelBooking(tenant: string, bookingId: number): Promise<boolean> {
  const booking = await get<{ id: number; status: string; credito_origem: string; cliente_id: number; servico_id: number; profissional_id: number; scheduled_date: string; start_time: string }>(
    "SELECT id, status, credito_origem, cliente_id, servico_id, profissional_id, scheduled_date, start_time FROM agendamentos WHERE id = ? AND tenant_id = ?",
    [bookingId, tenant],
  );
  if (!booking || booking.status === "concluido" || booking.status === "cancelado") return false;
  // Só o pedido que de fato cancelou devolve o crédito: dois cancelamentos
  // ao mesmo tempo não devolvem duas vezes.
  const cancelou = await run(
    "UPDATE agendamentos SET status = 'cancelado', updated_at = datetime('now') WHERE id = ? AND tenant_id = ? AND status NOT IN ('concluido', 'cancelado')",
    [bookingId, tenant],
  );
  if (!cancelou.changes) return false;
  if (booking.credito_origem === "pacote") {
    const pacote = await get<{ id: number }>(
      `SELECT id FROM pacotes_clientes WHERE tenant_id = ? AND cliente_id = ?
       ORDER BY comprado_em DESC, id DESC LIMIT 1`,
      [tenant, booking.cliente_id],
    );
    if (pacote) {
      await run(
        "UPDATE pacotes_clientes SET creditos_restantes = creditos_restantes + 1 WHERE id = ? AND tenant_id = ?",
        [pacote.id, tenant],
      );
    }
  }
  return true;
}
