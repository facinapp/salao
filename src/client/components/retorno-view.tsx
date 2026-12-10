/** Quem sumiu e pode voltar. */
import { api } from "../api";
import { formatDateInput } from "./date-input";
import { useAsync } from "../lib/use-async";
import { EmptyState, ErrorState, Screen, Skeleton } from "./ui/states";

interface Retorno {
  cliente_id: number;
  cliente_name: string;
  cliente_phone: string;
  ultima_visita: string;
  dias_sem_visita: number;
  mensagem: string;
  whatsapp_link: string;
}

export function RetornoView() {
  const carga = useAsync(() => api<{ lista: Retorno[] }>("GET", "/api/retencao/retorno"), []);
  const lista = carga.data?.lista ?? [];

  return (
    <Screen titulo="Retorno" subtitulo="Clientes que passaram do prazo sem aparecer.">
      {carga.carregando && !carga.data && <Skeleton />}
      {carga.erro && !carga.data && <div style={{ marginTop: 16 }}><ErrorState texto={carga.erro} onRetry={carga.recarregar} /></div>}
      {carga.data && lista.length === 0 && (
        <div style={{ marginTop: 16 }}>
          <EmptyState
            titulo="Ninguém sumiu"
            texto="Quando uma cliente passar do prazo sem voltar, o convite para o WhatsApp aparece aqui. O prazo mora em Ajustes."
          />
        </div>
      )}
      <div class="lista">
        {lista.map((r) => (
          <article key={r.cliente_id} class="card">
            <p style={{ margin: 0, fontWeight: 600 }}>{r.cliente_name}</p>
            <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
              Última visita {formatDateInput(r.ultima_visita)} · {r.dias_sem_visita} dias sem aparecer
            </p>
            {r.cliente_phone && <p style={{ margin: "4px 0 0", color: "#57534C" }}>{r.cliente_phone}</p>}
            <p style={{ margin: "8px 0 0", color: "#4A4640" }}>{r.mensagem}</p>
            <a href={r.whatsapp_link} target="_blank" rel="noreferrer" class="btn-primary" style={{ textDecoration: "none", marginTop: 12 }}>
              Chamar no WhatsApp
            </a>
          </article>
        ))}
      </div>
    </Screen>
  );
}
