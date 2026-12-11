/** Caixa do dia: o que entrou, por forma e por profissional. */
import { useState } from "preact/hooks";
import { api, mensagemDeErro } from "../api";
import { DateInput, formatDateInput, parseDateInput } from "./date-input";
import { formatBRL, hojeISO } from "../lib/format";
import { useAsync } from "../lib/use-async";
import { EmptyState, ErrorState, Screen, Skeleton } from "./ui/states";

interface Caixa {
  total: number;
  por_forma: Record<string, number>;
  comissao_por_profissional: Array<{ profissional_id: number; profissional_name: string; comissao: number; atendimentos: number }>;
  servicos: number;
  produtos: number;
  sinais: number;
}

const FORMAS: Record<string, string> = { pix: "Pix", dinheiro: "Dinheiro", cartao: "Cartão" };

export function CaixaView() {
  const [data, setData] = useState(hojeISO());
  const [de, setDe] = useState(formatDateInput(hojeISO()));
  const [ate, setAte] = useState(formatDateInput(hojeISO()));
  const [periodo, setPeriodo] = useState<Caixa | null>(null);
  const [periodoAviso, setPeriodoAviso] = useState("");
  const [periodoTrava, setPeriodoTrava] = useState("");
  const carga = useAsync(() => api<Caixa>("GET", `/api/owner/caixa?data=${data}`), [data]);
  async function verPeriodo() {
    const isoDe = parseDateInput(de);
    const isoAte = parseDateInput(ate);
    if (!isoDe || !isoAte) {
      setPeriodoAviso("Informe as duas datas.");
      return;
    }
    setPeriodoAviso("");
    setPeriodoTrava("");
    setPeriodo(null);
    try {
      const r = await api<Caixa>("GET", `/api/owner/caixa?de=${isoDe}&ate=${isoAte}`);
      setPeriodo(r);
    } catch (e) {
      const msg = mensagemDeErro(e);
      if (msg.includes("plano pago")) setPeriodoTrava(msg);
      else setPeriodoAviso(msg);
    }
  }

  const caixa = carga.data;
  const formas = Object.entries(caixa?.por_forma ?? {});

  return (
    <Screen titulo="Caixa" subtitulo="O que entrou neste dia, sem somar o que ainda não foi concluído.">
      <div style={{ marginTop: 16 }}>
        <DateInput
          value={formatDateInput(data)}
          onChange={(v) => {
            const iso = parseDateInput(v);
            if (iso) setData(iso);
          }}
        />
      </div>
      {carga.carregando && !caixa && <Skeleton linhas={2} />}
      {carga.erro && !caixa && <div style={{ marginTop: 16 }}><ErrorState texto={carga.erro} onRetry={carga.recarregar} /></div>}
      {caixa && (
        <div class="pilha">
          <div class="card" style={{ textAlign: "center" }}>
            <p class="font-mono" style={{ margin: 0, fontSize: 32, fontWeight: 700 }}>{formatBRL(caixa.total)}</p>
            <p style={{ margin: "4px 0 0", color: "#57534C" }}>
              {caixa.servicos} atendimentos · {caixa.produtos} produtos
            </p>
          </div>
          {caixa.total === 0 && formas.length === 0 && (
            <EmptyState titulo="Caixa ainda em zero" texto="Conclua um atendimento em Hoje e escolha como foi pago. O valor aparece aqui." />
          )}
          {formas.length > 0 && <h2 style={{ fontSize: 18, margin: "8px 0 0" }}>Por forma de pagamento</h2>}
          {formas.map(([forma, valor]) => (
            <div key={forma} class="card" style={{ display: "flex", justifyContent: "space-between" }}>
              <span>{FORMAS[forma] ?? forma}</span>
              <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(valor)}</span>
            </div>
          ))}
          {caixa.sinais > 0 && (
            <div class="card" style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Sinais confirmados</span>
              <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(caixa.sinais)}</span>
            </div>
          )}
          <h2 style={{ fontSize: 18, margin: "8px 0 0" }}>Comissão</h2>
          {caixa.comissao_por_profissional.length === 0 && (
            <p style={{ margin: 0, color: "#57534C" }}>Nenhuma comissão neste dia.</p>
          )}
          {caixa.comissao_por_profissional.map((c) => (
            <div key={c.profissional_id} class="card" style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <span>{c.profissional_name} · {c.atendimentos} {c.atendimentos === 1 ? "serviço" : "serviços"}</span>
              <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(c.comissao)}</span>
            </div>
          ))}
        </div>
      )}
      <h2 style={{ fontSize: 18, margin: "24px 0 8px" }}>Vários dias</h2>
      <p class="subtitulo">O caixa de um dia continua aberto. O fechamento de um período faz parte do plano pago.</p>
      <div style={{ marginTop: 12 }}>
        <label class="label" htmlFor="cx-de">De</label>
        <DateInput id="cx-de" value={de} onChange={setDe} />
      </div>
      <div style={{ marginTop: 12 }}>
        <label class="label" htmlFor="cx-ate">Até</label>
        <DateInput id="cx-ate" value={ate} onChange={setAte} />
      </div>
      <button type="button" class="btn-secondary" style={{ marginTop: 12 }} onClick={verPeriodo}>Ver o período</button>
      {periodoAviso && <p style={{ color: "#8B1D1D" }}>{periodoAviso}</p>}
      {periodoTrava && <article class="aviso-plano" style={{ marginTop: 12 }}><p style={{ margin: 0 }}>{periodoTrava}</p></article>}
      {periodo && (
        <article class="card" style={{ marginTop: 12, textAlign: "center" }}>
          <p class="font-mono" style={{ margin: 0, fontSize: 28, fontWeight: 700 }}>{formatBRL(periodo.total)}</p>
          <p style={{ margin: "4px 0 0", color: "#57534C" }}>{periodo.servicos} atendimentos no período</p>
        </article>
      )}
    </Screen>
  );
}
