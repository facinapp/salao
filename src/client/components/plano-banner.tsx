/** Uso do mês, sempre à vista, na linguagem do salão. */
import { api } from "../api";
import { useAsync } from "../lib/use-async";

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
    cobrancaAtiva: boolean;
  };
}

export function usePlano() {
  return useAsync(() => api<EstadoPlano>("GET", "/api/owner/plano"), []);
}

export function PlanoBanner() {
  const carga = usePlano();
  const e = carga.data;
  if (carga.carregando && !e) return <div class="skeleton" style={{ height: 72 }} />;
  if (!e) return null;
  const pago = e.plano === "pago";
  const teto = e.teto ?? Math.max(e.usados, 1);
  const pct = pago ? 100 : Math.min(100, Math.round((e.usados / teto) * 100));
  const tom = e.bloqueiaNovo ? "bloqueio" : e.emCarencia ? "folga" : "";
  return (
    <section class={tom ? `aviso-plano ${tom}` : "card"} style={{ marginBottom: 16 }} aria-live="polite">
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "baseline" }}>
        <p style={{ margin: 0, fontWeight: 700 }}>
          {pago ? "Plano pago" : "Plano grátis"}
        </p>
        <p class="font-mono" style={{ margin: 0, fontWeight: 700 }}>
          {pago ? `${e.usados} neste mês` : `${e.usados} de ${e.teto}`}
        </p>
      </div>
      <div class="barra" style={{ marginTop: 10 }} aria-hidden="true">
        <span style={{ width: `${pct}%` }} />
      </div>
      <p style={{ margin: "8px 0 0", fontSize: 14 }}>
        {pago
          ? "Agendamentos sem teto. A agenda, o caixa do dia e o que já está marcado seguem iguais."
          : "Agendamentos que entraram na agenda neste mês. Lista de espera não entra na conta."}
      </p>
      {e.aviso && <p style={{ margin: "8px 0 0", fontWeight: 600 }}>{e.aviso}</p>}
    </section>
  );
}
