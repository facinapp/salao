/**
 * Rotas públicas — agendamento de servicos, sem login.
 *
 * Tudo aqui é público por natureza: servicos, profissionais, horários, pacotes
 * e o agendamento em si. O tenant vem de `?tenant=` (vitrine) ou do host.
 * Nada aqui toca dado do dono.
 *
 * Regras (revisão de segurança):
 *  - Salão que não existe (sem linha em `tenants`, fora o piloto `default`)
 *    responde 404 antes de ler plano ou criar qualquer linha.
 *  - Agendar: no máximo 30 por hora por IP e salão (LIMITE_PUBLICO, chave
 *    `pub:<salão>:<ip>`), contados só depois que o pedido passou na
 *    validação (erro de formulário não conta). IPv6 conta pelo bloco /64.
 *    Não há teto por salão inteiro: ele deixaria qualquer um trancar a agenda.
 *  - Consultar, cancelar e remarcar pedem o código do agendamento E o
 *    telefone, com 20 tentativas por IP e salão em 15 min (LIMITE_CONSULTA,
 *    chave `consulta:<salão>:<ip>`). Só o código novo, com final aleatório
 *    (`AGD-N-XXXXXX`), vale aqui: o antigo (`AGD-N`) é sequencial e dava
 *    para chutar o do vizinho; quem tem um código antigo fala com o salão.
 *    Só o telefone não lista nada. A resposta traz só data, hora, serviço,
 *    profissional e status.
 */
import { Hono } from "hono";
import { get, query, run } from "../db.ts";
import { tenantId, DEFAULT_TENANT } from "../lib/tenancy.ts";
import { LIMITE_PUBLICO, LIMITE_CONSULTA, tentar, mensagemBloqueio } from "../core/limite.ts";
import { ipParaLimite } from "../lib/ip.ts";
import { codigoPublicoValido } from "../lib/identifiers.ts";
import { getSettings, horarioDoDia, isFolga, fichaDoTenant, nomeDaLoja, pixDaLoja } from "../lib/settings.ts";
import { mostrarMarca } from "../lib/plg.ts";
import { createBooking, cancelBooking, isPastDateTime } from "../lib/create-booking.ts";
import { getBookingByIdentifier, vagasOcupadas, promoverListaEspera, SQL_TEM_VAGA, type BookingRow } from "../lib/bookings.ts";
import { podeMarcarAgendamento, registrarAgendamentoNaAgenda } from "../lib/plg.ts";
import { carregarAgendamentoFila, gerarFilaParaAgendamento, limparFilaPendente } from "../lib/lembretes.ts";
import { digitsOnly, isValidPhoneBR, isValidDateBR, isValidTimeBR, minutesToTime } from "../../shared/format.ts";
import { ensureSeeded } from "../seed.ts";

export const publicRoutes = new Hono();

/** O salão existe? O piloto `default` sempre existe (o seed cria). */
export async function salaoExiste(tenant: string): Promise<boolean> {
  if (tenant === DEFAULT_TENANT) return true;
  const row = await get<{ tenant_id: string }>("SELECT tenant_id FROM tenants WHERE tenant_id = ?", [tenant]).catch(() => null);
  return Boolean(row);
}

// Salão que não existe: 404 antes de qualquer leitura de plano (que criava
// linha em tenant_plano para qualquer ?tenant=) ou escrita.
publicRoutes.use("/api/public/*", async (c, next) => {
  if (c.req.path === "/api/public/auth-config" || c.req.path === "/api/public/tenant") return next();
  if (!(await salaoExiste(tenantId(c)))) return c.json({ error: "Salão não encontrado." }, 404);
  return next();
});

/** O mínimo que a rota aberta devolve de um agendamento. */
function resumoPublico(r: BookingRow) {
  return {
    identifier: r.identifier,
    scheduled_date: r.scheduled_date,
    start_time: r.start_time,
    end_time: r.end_time,
    status: r.status,
    servico_name: r.servico_name ?? "",
    profissional_name: r.profissional_name ?? "",
  };
}

/** Código + telefone, com limite por IP. `null` + resposta pronta quando não passa. */
async function agendamentoDoCliente(
  c: Parameters<typeof tenantId>[0] & { json: (b: unknown, s: number) => Response },
  tenant: string, identifier: string, telefoneBruto: string,
): Promise<{ booking: BookingRow } | { resposta: Response }> {
  const espera = await tentar([[`consulta:${tenant}:${ipParaLimite(c as never)}`, LIMITE_CONSULTA]]);
  if (espera > 0) return { resposta: c.json({ error: mensagemBloqueio(espera) }, 429) };
  const telefone = digitsOnly(telefoneBruto);
  if (!isValidPhoneBR(telefone)) return { resposta: c.json({ error: "Informe o telefone com DDD." }, 400) };
  const codigo = String(identifier ?? "").trim().toUpperCase();
  if (!codigo) return { resposta: c.json({ error: "Informe o código do agendamento." }, 400) };
  if (!codigoPublicoValido(codigo)) {
    return { resposta: c.json({ error: "Este código não vale mais aqui. Para consultar, cancelar ou remarcar este horário, fale com o salão.", codigo_antigo: true }, 400) };
  }
  const booking = await getBookingByIdentifier(tenant, codigo);
  if (!booking || booking.cliente_phone !== telefone) {
    return { resposta: c.json({ error: "Agendamento não encontrado." }, 404) };
  }
  return { booking };
}

publicRoutes.get("/api/public/loja", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  const ficha = await fichaDoTenant(tenant);
  const nome = await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined);
  return c.json({
    tenant,
    nome,
    whatsapp: settings.whatsapp.trim() || ficha.whatsapp,
    endereco: settings.endereco.trim(),
    horarios: settings.horarios,
    mostrar_marca: await mostrarMarca(tenant),
    pix: {
      configurado: pixDaLoja(settings, tenant, c.env as Record<string, unknown> | undefined, nome) !== null,
    },
  });
});

publicRoutes.get("/api/public/servicos", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const rows = await query(
    "SELECT id, name, description, duration, price, capacidade, color, category FROM servicos WHERE tenant_id = ? ORDER BY name",
    [tenant],
  );
  return c.json({ servicos: rows });
});

publicRoutes.get("/api/public/profissionais", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const rows = await query(
    "SELECT id, name, title, color FROM profissionais WHERE tenant_id = ? ORDER BY name",
    [tenant],
  );
  return c.json({ profissionais: rows });
});

publicRoutes.get("/api/public/pacotes", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const rows = await query(
    "SELECT id, nome, servicos_inclusos, preco, validade_dias FROM pacotes WHERE tenant_id = ? AND ativo = 1 ORDER BY preco",
    [tenant],
  );
  return c.json({ pacotes: rows });
});

/**
 * Horários livres de um dia, para um servico e um profissional.
 * `profissional_id=0` = qualquer profissional: o slot vale quando algum
 * profissional tem vaga. Cada slot traz vagas_restantes e profissionais livres.
 */
publicRoutes.get("/api/public/disponibilidade", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const servicoId = Number(c.req.query("servico_id") ?? 0);
  const profissionalId = Number(c.req.query("profissional_id") ?? 0);
  const data = c.req.query("data") ?? "";
  if (!Number.isInteger(servicoId) || servicoId <= 0) return c.json({ error: "Escolha o serviço." }, 400);
  if (!isValidDateBR(data)) return c.json({ error: "Data inválida." }, 400);
  const servico = await get<{ id: number; name: string; duration: number; price: number; capacidade: number }>(
    "SELECT id, name, duration, price, capacidade FROM servicos WHERE id = ? AND tenant_id = ?",
    [servicoId, tenant],
  );
  if (!servico) return c.json({ error: "Serviço não encontrado." }, 404);
  const settings = await getSettings(tenant);
  const dia = horarioDoDia(settings, data);
  if (!dia) return c.json({ servico, data, horarios: [] });
  const profissionais = profissionalId > 0
    ? await query<{ id: number; name: string }>(
        "SELECT id, name FROM profissionais WHERE id = ? AND tenant_id = ?", [profissionalId, tenant],
      )
    : await query<{ id: number; name: string }>(
        "SELECT id, name FROM profissionais WHERE tenant_id = ? ORDER BY name", [tenant],
      );
  if (profissionais.length === 0) return c.json({ error: "Profissional não encontrado." }, 404);
  const now = new Date();
  const antecedenciaMs = settings.antecedencia_minima_min * 60 * 1000;
  const inicioMin = Number(dia.inicio.slice(0, 2)) * 60 + Number(dia.inicio.slice(3, 5));
  const fimMin = Number(dia.fim.slice(0, 2)) * 60 + Number(dia.fim.slice(3, 5));
  const passo = Math.max(15, settings.intervalo_min);
  const horarios: Array<{ hora: string; vagas_restantes: number; profissionais: Array<{ id: number; name: string }> }> = [];
  for (let start = inicioMin; start + servico.duration <= fimMin; start += passo) {
    const hora = minutesToTime(start);
    const [y, m, d] = data.split("-").map(Number);
    const [hh, mm] = hora.split(":").map(Number);
    const slot = new Date(y, m - 1, d, hh, mm, 0, 0);
    if (slot.getTime() - now.getTime() < antecedenciaMs) continue;
    const livres: Array<{ id: number; name: string }> = [];
    let vagas = 0;
    for (const prof of profissionais) {
      if (await isFolga(tenant, prof.id, data)) continue;
      const ocupadas = await vagasOcupadas(tenant, servico.id, prof.id, data, hora);
      if (ocupadas < servico.capacidade) {
        livres.push(prof);
        vagas = Math.max(vagas, servico.capacidade - ocupadas);
      }
    }
    if (livres.length > 0) horarios.push({ hora, vagas_restantes: vagas, profissionais: livres });
  }
  return c.json({ servico, data, horarios });
});

publicRoutes.post("/api/public/agendamentos", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as {
    nome?: string; telefone?: string; email?: string; servico_id?: number;
    profissional_id?: number; data?: string; hora?: string; observacoes?: string;
    termo_aceito?: boolean;
  } | null;
  if (!body) return c.json({ error: "Dados inválidos." }, 400);
  let profissionalId = Number(body.profissional_id ?? 0);
  if (profissionalId === 0) {
    const servico = await get<{ capacidade: number }>(
      "SELECT capacidade FROM servicos WHERE id = ? AND tenant_id = ?", [Number(body.servico_id ?? 0), tenant],
    );
    if (!servico) return c.json({ error: "Escolha o serviço." }, 400);
    const profissionais = await query<{ id: number }>(
      "SELECT id FROM profissionais WHERE tenant_id = ? ORDER BY id", [tenant],
    );
    let escolhido = 0;
    for (const prof of profissionais) {
      if (await isFolga(tenant, prof.id, String(body.data ?? ""))) continue;
      const ocupadas = await vagasOcupadas(tenant, Number(body.servico_id), prof.id, String(body.data ?? ""), String(body.hora ?? ""));
      if (ocupadas < servico.capacidade) { escolhido = prof.id; break; }
    }
    if (!escolhido) return c.json({ error: "Sem vaga neste horário." }, 409);
    profissionalId = escolhido;
  }
  const result = await createBooking(
    {
      tenant,
      nome: body.nome ?? "",
      telefone: body.telefone ?? "",
      email: body.email ?? "",
      servicoId: Number(body.servico_id ?? 0),
      profissionalId,
      data: String(body.data ?? ""),
      hora: String(body.hora ?? ""),
      observacoes: body.observacoes ?? "",
      termoAceito: body.termo_aceito === true,
      origem: "agendamento_publico",
      publico: true,
      // Conta só pedido válido, logo antes de gravar.
      limite: () => tentar([[`pub:${tenant}:${ipParaLimite(c)}`, LIMITE_PUBLICO]]),
    },
    (c.env ?? {}) as Record<string, unknown>,
  );
  if (!result.ok) {
    if (result.status === 429) return c.json({ error: mensagemBloqueio(result.espera ?? 60) }, 429);
    return c.json({ error: result.error }, result.status === 409 ? 409 : 400);
  }
  const settings = await getSettings(tenant);
  const shopName = await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined);
  const apt = await carregarAgendamentoFila(tenant, result.bookingId!);
  if (apt) await gerarFilaParaAgendamento(tenant, shopName, apt, settings.lembrete_janelas);
  const booking = await getBookingByIdentifier(tenant, result.identifier!);
  return c.json({
    ok: true,
    identifier: result.identifier,
    lista_espera: result.listaEspera,
    credito_origem: result.creditoOrigem,
    total: result.total,
    sinal_valor: result.sinalValor,
    sinal_pix: result.sinalPix ?? "",
    pix_payload: result.pixPayload ?? "",
    booking: booking ? resumoPublico(booking) : null,
  }, 201);
});

/**
 * O agendamento do cliente, pelo código (mostrado na confirmação) E pelo
 * telefone. Só o telefone não lista nada: qualquer um sabe o telefone de
 * alguém.
 */
publicRoutes.get("/api/public/meus-agendamentos", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const achado = await agendamentoDoCliente(c, tenant, c.req.query("codigo") ?? "", c.req.query("telefone") ?? "");
  if ("resposta" in achado) {
    if (achado.resposta.status === 404) return c.json({ agendamentos: [] });
    return achado.resposta;
  }
  return c.json({ agendamentos: [resumoPublico(achado.booking)] });
});

publicRoutes.post("/api/public/agendamentos/:id/cancelar", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { telefone?: string } | null;
  const achado = await agendamentoDoCliente(c, tenant, c.req.param("id"), body?.telefone ?? "");
  if ("resposta" in achado) return achado.resposta;
  const booking = achado.booking;
  if (booking.status === "concluido" || booking.status === "cancelado") {
    return c.json({ error: "Este agendamento não pode ser cancelado." }, 400);
  }
  await cancelBooking(tenant, booking.id);
  await promoverListaEspera(tenant, booking.servico_id, booking.profissional_id, booking.scheduled_date, booking.start_time);
  return c.json({ ok: true });
});

publicRoutes.post("/api/public/agendamentos/:id/remarcar", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as {
    telefone?: string; data?: string; hora?: string; profissional_id?: number;
  } | null;
  const achado = await agendamentoDoCliente(c, tenant, c.req.param("id"), body?.telefone ?? "");
  if ("resposta" in achado) return achado.resposta;
  const booking = achado.booking;
  if (!isValidDateBR(String(body?.data ?? ""))) return c.json({ error: "Data inválida." }, 400);
  if (booking.status === "concluido" || booking.status === "cancelado") {
    return c.json({ error: "Este agendamento não pode ser remarcado." }, 400);
  }
  const profissionalId = Number(body?.profissional_id ?? booking.profissional_id);
  // O profissional do corpo tem de ser deste salão.
  const profissional = await get<{ id: number }>(
    "SELECT id FROM profissionais WHERE id = ? AND tenant_id = ?", [profissionalId, tenant],
  );
  if (!profissional) return c.json({ error: "Profissional não encontrado." }, 400);
  const hora = String(body?.hora ?? "");
  if (!isValidTimeBR(hora)) return c.json({ error: "Hora inválida." }, 400);
  const servico = await get<{ duration: number; capacidade: number }>(
    "SELECT duration, capacidade FROM servicos WHERE id = ? AND tenant_id = ?", [booking.servico_id, tenant],
  );
  if (!servico) return c.json({ error: "Serviço não encontrado." }, 404);
  const settings = await getSettings(tenant);
  const novaData = String(body!.data);
  const dia = horarioDoDia(settings, novaData);
  if (!dia) return c.json({ error: "O salão não abre neste dia." }, 400);
  if (hora < dia.inicio || hora >= dia.fim) return c.json({ error: "Horário fora do funcionamento." }, 400);
  const fimHora = minutesToTime(Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5)) + servico.duration);
  if (fimHora > dia.fim) return c.json({ error: "O serviço termina depois do fechamento." }, 400);
  // Mesmas regras de horário do agendamento novo: no futuro e com a antecedência do salão.
  const agora = new Date();
  if (isPastDateTime(novaData, hora, agora)) return c.json({ error: "Escolha um horário no futuro." }, 400);
  const [y, m, d] = novaData.split("-").map(Number);
  const [hh, mm] = hora.split(":").map(Number);
  if (new Date(y, m - 1, d, hh, mm, 0, 0).getTime() - agora.getTime() < settings.antecedencia_minima_min * 60 * 1000) {
    return c.json({ error: `Remarque com pelo menos ${settings.antecedencia_minima_min} min de antecedência.` }, 400);
  }
  if (await isFolga(tenant, profissionalId, novaData)) {
    return c.json({ error: "O profissional não atende neste dia." }, 400);
  }
  const ocupadas = await vagasOcupadas(tenant, booking.servico_id, profissionalId, novaData, hora);
  if (ocupadas >= servico.capacidade) return c.json({ error: "Sem vaga neste horário." }, 409);
  // Da lista de espera para um horário livre: entra na agenda, então vale o
  // teto do grátis e conta no mês, como um agendamento novo.
  const saiDaEspera = booking.status === "lista_espera";
  if (saiDaEspera) {
    const permitido = await podeMarcarAgendamento(tenant);
    if (!permitido.ok) return c.json({ error: permitido.error }, 403);
  }
  const old = { servico_id: booking.servico_id, profissional_id: booking.profissional_id, date: booking.scheduled_date, time: booking.start_time };
  // Conferir a vaga e mudar o horário numa instrução só (dois pedidos ao
  // mesmo tempo não pegam a última vaga os dois).
  const mudou = await run(
    `UPDATE agendamentos SET scheduled_date = ?, start_time = ?, end_time = ?, profissional_id = ?,
       status = CASE WHEN status = 'lista_espera' THEN 'agendado' ELSE status END, updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ? AND status NOT IN ('concluido', 'cancelado') AND ${SQL_TEM_VAGA}`,
    [novaData, hora, fimHora, profissionalId, booking.id, tenant,
     tenant, booking.servico_id, profissionalId, novaData, hora, booking.id, servico.capacidade],
  );
  if (!mudou.changes) return c.json({ error: "Sem vaga neste horário." }, 409);
  if (saiDaEspera) await registrarAgendamentoNaAgenda(tenant, booking.id);
  await limparFilaPendente(tenant, booking.id);
  const apt = await carregarAgendamentoFila(tenant, booking.id);
  if (apt) await gerarFilaParaAgendamento(tenant, await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined), apt, settings.lembrete_janelas);
  await promoverListaEspera(tenant, old.servico_id, old.profissional_id, old.date, old.time);
  const updated = await getBookingByIdentifier(tenant, booking.identifier);
  return c.json({ ok: true, booking: updated ? resumoPublico(updated) : null });
});

publicRoutes.get("/api/public/auth-config", async (c) => {
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  const shopName = await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined);
  return c.json({
    tenant,
    google: typeof (c.env as Record<string, unknown> | undefined)?.GOOGLE_CLIENT_ID === "string"
      && Boolean((c.env as Record<string, unknown>).GOOGLE_CLIENT_ID),
    emailSenha: true,
    pin: true,
    shopName,
  });
});

publicRoutes.get("/api/public/tenant", async (c) => {
  const tenant = tenantId(c);
  const row = await get<{ nome: string; whatsapp: string }>(
    "SELECT nome, whatsapp FROM tenants WHERE tenant_id = ?", [tenant],
  ).catch(() => null);
  return c.json({ tenant, nome: row?.nome ?? "", whatsapp: row?.whatsapp ?? "" });
});
