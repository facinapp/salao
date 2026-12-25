/** Agenda: lista, ficha do horário e um horário novo. */
import { useState } from "preact/hooks";
import { api, mensagemDeErro, type Agendamento, type Profissional, type Servico } from "../api";
import { DateInput, formatDateInput, parseDateInput } from "./date-input";
import { formatBRL, statusPill } from "../lib/format";
import { useAsync } from "../lib/use-async";
import { Aviso, Campo, EmptyState, ErrorState, Screen, Skeleton } from "./ui/states";

interface Catalogo {
  agendamentos: Agendamento[];
  servicos: Servico[];
  profissionais: Profissional[];
}

const VAZIO = { nome: "", telefone: "", servico_id: 0, profissional_id: 0, data: "", hora: "09:00" };

export function AgendaView() {
  const carga = useAsync(async (): Promise<Catalogo> => {
    const [a, s, p] = await Promise.all([
      api<{ agendamentos: Agendamento[] }>("GET", "/api/owner/agendamentos"),
      api<{ servicos: Servico[] }>("GET", "/api/owner/servicos"),
      api<{ profissionais: Profissional[] }>("GET", "/api/owner/profissionais"),
    ]);
    return { agendamentos: a.agendamentos, servicos: s.servicos, profissionais: p.profissionais };
  }, []);
  const [aberto, setAberto] = useState<Agendamento | null>(null);
  const [criando, setCriando] = useState(false);
  const [form, setForm] = useState(VAZIO);
  const [aviso, setAviso] = useState("");
  const [salvando, setSalvando] = useState(false);

  async function criar() {
    const iso = parseDateInput(form.data);
    if (!iso) {
      setAviso("Informe a data no formato DD/MM/AAAA.");
      return;
    }
    setSalvando(true);
    setAviso("");
    try {
      await api("POST", "/api/owner/agendamentos", {
        nome: form.nome,
        telefone: form.telefone,
        servico_id: form.servico_id,
        profissional_id: form.profissional_id,
        data: iso,
        hora: form.hora,
      });
      setForm(VAZIO);
      setCriando(false);
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    } finally {
      setSalvando(false);
    }
  }

  async function mudar(status: string, forma?: string) {
    if (!aberto) return;
    setAviso("");
    try {
      await api("PATCH", `/api/owner/agendamentos/${aberto.id}/status`, { status, forma_pagamento: forma });
      setAberto(null);
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    }
  }

  // A agenda pública não gasta crédito de pacote sozinha: a dona aplica aqui.
  async function usarPacote() {
    if (!aberto) return;
    setAviso("");
    try {
      await api("POST", `/api/owner/agendamentos/${aberto.id}/usar-pacote`);
      setAberto(null);
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    }
  }

  const lista = carga.data?.agendamentos ?? [];

  return (
    <Screen titulo="Agenda" subtitulo="Todos os horários do salão, do mais recente ao mais antigo.">
      <button type="button" class="btn-primary" style={{ marginTop: 16 }} onClick={() => { setCriando(true); setAberto(null); }}>
        Novo horário
      </button>
      {aviso && <Aviso texto={aviso} />}
      {criando && (
        <div class="card" style={{ marginTop: 16 }}>
          <Campo id="ag-nome" rotulo="Nome da cliente">
            <input id="ag-nome" class="field" value={form.nome} onInput={(e) => setForm({ ...form, nome: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="ag-tel" rotulo="Telefone com DDD">
            <input id="ag-tel" class="field" inputMode="tel" value={form.telefone} onInput={(e) => setForm({ ...form, telefone: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="ag-serv" rotulo="Serviço">
            <select id="ag-serv" class="field" value={form.servico_id} onChange={(e) => setForm({ ...form, servico_id: Number((e.target as HTMLSelectElement).value) })}>
              <option value={0}>Escolha</option>
              {(carga.data?.servicos ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Campo>
          <Campo id="ag-prof" rotulo="Profissional">
            <select id="ag-prof" class="field" value={form.profissional_id} onChange={(e) => setForm({ ...form, profissional_id: Number((e.target as HTMLSelectElement).value) })}>
              <option value={0}>Escolha</option>
              {(carga.data?.profissionais ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Campo>
          <Campo id="ag-data" rotulo="Data">
            <DateInput id="ag-data" value={form.data} onChange={(v) => setForm({ ...form, data: v })} />
          </Campo>
          <Campo id="ag-hora" rotulo="Hora">
            <input id="ag-hora" class="field" value={form.hora} onInput={(e) => setForm({ ...form, hora: (e.target as HTMLInputElement).value })} />
          </Campo>
          <div class="acoes">
            <button type="button" class="btn-secondary" onClick={() => setCriando(false)}>Fechar</button>
            <button type="button" class="btn-primary" disabled={salvando || !form.nome} onClick={criar}>
              {salvando ? "Salvando..." : "Guardar horário"}
            </button>
          </div>
        </div>
      )}
      {carga.carregando && !carga.data && <Skeleton />}
      {carga.erro && !carga.data && <div style={{ marginTop: 16 }}><ErrorState texto={carga.erro} onRetry={carga.recarregar} /></div>}
      {carga.data && lista.length === 0 && !criando && (
        <div style={{ marginTop: 16 }}>
          <EmptyState
            titulo="Agenda vazia"
            texto="Quando a cliente marcar ou você lançar um horário, ele aparece aqui."
            acao="Lançar o primeiro horário"
            onAcao={() => setCriando(true)}
          />
        </div>
      )}
      <div class="lista">
        {lista.map((b) => {
          const pill = statusPill(b.status);
          return (
            <button key={b.id} type="button" class="item" onClick={() => { setAberto(b); setCriando(false); }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <span style={{ fontWeight: 600 }}>{b.cliente_name}</span>
                <span class="pill" style={{ background: pill.bg, color: pill.color }}>{pill.label}</span>
              </div>
              <p style={{ margin: "6px 0 0", color: "#57534C", fontSize: 14 }}>
                {formatDateInput(b.scheduled_date)} às {b.start_time} · {b.servico_name}
              </p>
            </button>
          );
        })}
      </div>
      {aberto && (
        <article class="card" style={{ marginTop: 16 }}>
          <p style={{ margin: 0, fontWeight: 700, fontSize: 18 }}>{aberto.cliente_name}</p>
          <p style={{ margin: "6px 0 0", color: "#4A4640" }}>{aberto.servico_name} com {aberto.profissional_name}</p>
          <p class="font-mono" style={{ margin: "6px 0 0", color: "#57534C" }}>
            {formatDateInput(aberto.scheduled_date)} · {aberto.start_time} às {aberto.end_time}
          </p>
          <p style={{ margin: "6px 0 0" }}>{formatBRL(aberto.total)} · código {aberto.identifier}</p>
          {aberto.cliente_phone && <p style={{ margin: "6px 0 0", color: "#57534C" }}>{aberto.cliente_phone}</p>}
          {aberto.observacoes?.trim() && <p style={{ margin: "6px 0 0" }}>{aberto.observacoes}</p>}
          <div class="acoes">
            {aberto.status === "agendado" && <button type="button" class="btn-secondary" onClick={() => mudar("confirmado")}>Confirmar</button>}
            {aberto.status === "confirmado" && <button type="button" class="btn-primary" onClick={() => mudar("concluido", "pix")}>Concluir no Pix</button>}
            {(aberto.status === "agendado" || aberto.status === "confirmado") && aberto.credito_origem !== "pacote" && (
              <button type="button" class="btn-secondary" onClick={usarPacote}>Usar crédito do pacote</button>
            )}
            {(aberto.status === "agendado" || aberto.status === "confirmado" || aberto.status === "lista_espera") && (
              <button type="button" class="btn-secondary" onClick={() => mudar("cancelado")}>Cancelar</button>
            )}
          </div>
          <button type="button" class="btn-secondary" style={{ marginTop: 8 }} onClick={() => setAberto(null)}>Fechar</button>
        </article>
      )}
    </Screen>
  );
}
