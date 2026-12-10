/** Confirmações e lembretes que saem no WhatsApp, na mão. */
import { api, mensagemDeErro, type FilaItem } from "../api";
import { useAsync } from "../lib/use-async";
import { Aviso, EmptyState, ErrorState, Screen, Skeleton } from "./ui/states";
import { useState } from "preact/hooks";

export function LembretesView() {
  const carga = useAsync(() => api<{ fila: FilaItem[] }>("GET", "/api/lembretes"), []);
  const [aviso, setAviso] = useState("");
  const fila = (carga.data?.fila ?? []).filter((f) => f.status === "pendente");
  const confirmacoes = fila.filter((f) => f.tipo === "confirmacao");
  const lembretes = fila.filter((f) => f.tipo !== "confirmacao");

  async function marcar(id: number) {
    setAviso("");
    try {
      await api("POST", `/api/lembretes/${id}/enviado`);
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    }
  }

  function bloco(titulo: string, itens: FilaItem[], vazio: string) {
    return (
      <section style={{ marginTop: 22 }}>
        <h2 style={{ fontSize: 18, margin: "0 0 12px" }}>{titulo}</h2>
        {itens.length === 0 && <p style={{ margin: 0, color: "#57534C" }}>{vazio}</p>}
        <div class="lista" style={{ marginTop: itens.length ? 0 : 0 }}>
          {itens.map((f) => (
            <article key={f.id} class="card">
              <p style={{ margin: 0, fontWeight: 600 }}>{f.cliente_name}</p>
              <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 13 }}>Código {f.identifier}</p>
              <p style={{ margin: "8px 0 0", color: "#4A4640" }}>{f.mensagem}</p>
              <div class="acoes">
                <a href={f.whatsapp_link} target="_blank" rel="noreferrer" class="btn-primary" style={{ textDecoration: "none" }}>
                  Abrir no WhatsApp
                </a>
                <button type="button" class="btn-secondary" onClick={() => marcar(f.id)}>Marcar enviado</button>
              </div>
            </article>
          ))}
        </div>
      </section>
    );
  }

  return (
    <Screen titulo="Lembretes" subtitulo="Nada sai sozinho. Você abre o WhatsApp e marca quando enviou.">
      {aviso && <Aviso texto={aviso} />}
      {carga.carregando && !carga.data && <Skeleton />}
      {carga.erro && !carga.data && <div style={{ marginTop: 16 }}><ErrorState texto={carga.erro} onRetry={carga.recarregar} /></div>}
      {carga.data && fila.length === 0 && (
        <div style={{ marginTop: 16 }}>
          <EmptyState titulo="Nada para enviar agora" texto="Confirmações e lembretes aparecem aqui quando um horário se aproxima." />
        </div>
      )}
      {carga.data && fila.length > 0 && (
        <>
          {bloco("Confirmar hoje", confirmacoes, "Nenhuma confirmação pendente.")}
          {bloco("Lembretes", lembretes, "Nenhum lembrete pendente.")}
        </>
      )}
    </Screen>
  );
}
