/** O dia do salão: quantos horários e quanto entrou. */
import { useState } from "preact/hooks";
import { api, mensagemDeErro, type Agendamento } from "../api";
import { DateInput, formatDateInput, parseDateInput } from "./date-input";
import { formatBRL, hojeISO, statusPill } from "../lib/format";
import { useAsync } from "../lib/use-async";
import { Aviso, EmptyState, ErrorState, Screen, Skeleton } from "./ui/states";

interface Resumo {
  total: number;
  receita: number;
  proximos: Agendamento[];
}

export function HojeView() {
  const [data, setData] = useState(hojeISO());
  const [forma, setForma] = useState<Record<number, string>>({});
  const [aviso, setAviso] = useState("");
  const carga = useAsync(
    () => api<Resumo>("GET", `/api/owner/resumo?data=${data}`),
    [data],
  );

  async function mudarStatus(id: number, status: string) {
    setAviso("");
    try {
      const body: Record<string, unknown> = { status };
      if (status === "concluido") {
        const pagamento = forma[id];
        if (!pagamento) {
          setAviso("Escolha como a cliente pagou para concluir.");
          return;
        }
        body.forma_pagamento = pagamento;
      }
      await api("PATCH", `/api/owner/agendamentos/${id}/status`, body);
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    }
  }

  async function confirmarSinal(id: number) {
    setAviso("");
    try {
      await api("POST", `/api/owner/agendamentos/${id}/sinal-confirmado`);
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    }
  }

  const resumo = carga.data;

  return (
    <Screen titulo="Hoje" subtitulo="Quem vem, o que foi feito e o que entrou no caixa.">
      <div style={{ marginTop: 16 }}>
        <DateInput
          value={formatDateInput(data)}
          onChange={(v) => {
            const iso = parseDateInput(v);
            if (iso) setData(iso);
          }}
        />
      </div>
      {aviso && <Aviso texto={aviso} />}
      {carga.carregando && !resumo && <Skeleton />}
      {carga.erro && !resumo && <div style={{ marginTop: 16 }}><ErrorState texto={carga.erro} onRetry={carga.recarregar} /></div>}
      {resumo && (
        <>
          <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
            <div class="card" style={{ flex: 1, textAlign: "center" }}>
              <p class="font-mono" style={{ margin: 0, fontSize: 28, fontWeight: 700 }}>{resumo.total}</p>
              <p style={{ margin: 0, color: "#57534C", fontSize: 13 }}>horários</p>
            </div>
            <div class="card" style={{ flex: 1, textAlign: "center" }}>
              <p class="font-mono" style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>{formatBRL(resumo.receita)}</p>
              <p style={{ margin: 0, color: "#57534C", fontSize: 13 }}>no caixa</p>
            </div>
          </div>
          <h2 style={{ fontSize: 18, margin: "22px 0 0" }}>Próximos horários</h2>
          {resumo.proximos.length === 0 && (
            <div style={{ marginTop: 12 }}>
              <EmptyState
                titulo="Dia livre"
                texto="Nenhum horário nesta data. A agenda guarda os próximos atendimentos."
              />
            </div>
          )}
          <div class="lista">
            {resumo.proximos.map((b) => {
              const pill = statusPill(b.status);
              return (
                <article key={b.id} class="card">
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <p style={{ margin: 0, fontWeight: 600 }}>{b.cliente_name}</p>
                    <span class="pill" style={{ background: pill.bg, color: pill.color }}>{pill.label}</span>
                  </div>
                  <p style={{ margin: "6px 0 0", color: "#4A4640", fontSize: 14 }}>
                    {b.servico_name} com {b.profissional_name}
                  </p>
                  <p class="font-mono" style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
                    {b.start_time} às {b.end_time} · {formatBRL(b.total)}
                  </p>
                  <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 13 }}>Código {b.identifier}</p>
                  {b.sinal_status === "pendente" && (
                    <p style={{ margin: "8px 0 0", color: "#78440A", background: "#FBF0D9", borderRadius: 8, padding: "8px 10px", fontSize: 14 }}>
                      Sinal de {formatBRL(b.sinal_valor)} ainda não caiu.
                      <button
                        type="button"
                        style={{ background: "none", border: "none", color: "#78440A", fontWeight: 700, marginLeft: 8, cursor: "pointer", minHeight: 48 }}
                        onClick={() => confirmarSinal(b.id)}
                      >
                        Confirmar recebimento
                      </button>
                    </p>
                  )}
                  <div class="acoes">
                    {b.status === "agendado" && (
                      <button type="button" class="btn-secondary" onClick={() => mudarStatus(b.id, "confirmado")}>Confirmar</button>
                    )}
                    {b.status === "confirmado" && (
                      <>
                        <select
                          class="field"
                          aria-label="Forma de pagamento"
                          value={forma[b.id] ?? ""}
                          onChange={(e) => setForma({ ...forma, [b.id]: (e.target as HTMLSelectElement).value })}
                        >
                          <option value="">Pagamento</option>
                          <option value="pix">Pix</option>
                          <option value="dinheiro">Dinheiro</option>
                          <option value="cartao">Cartão</option>
                        </select>
                        <button type="button" class="btn-primary" onClick={() => mudarStatus(b.id, "concluido")}>Concluir</button>
                      </>
                    )}
                    {(b.status === "agendado" || b.status === "confirmado") && (
                      <button type="button" class="btn-secondary" onClick={() => mudarStatus(b.id, "cancelado")}>Cancelar</button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
    </Screen>
  );
}
