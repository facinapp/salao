/** Receita do período. No grátis, a tela explica e o caixa do dia continua. */
import { useState } from "preact/hooks";
import { api, mensagemDeErro } from "../api";
import { DateInput, formatDateInput, parseDateInput } from "./date-input";
import { formatBRL, hojeISO } from "../lib/format";
import { Campo, EmptyState, ErrorState, Screen } from "./ui/states";

interface Fatia { nome: string; receita: number; atendimentos: number }
interface Relatorio {
  disponivel: boolean;
  de: string;
  ate: string;
  receita: number;
  por_profissional: Fatia[];
  por_servico: Fatia[];
}

export function RelatoriosView() {
  const inicio = hojeISO();
  const [de, setDe] = useState(formatDateInput(inicio));
  const [ate, setAte] = useState(formatDateInput(inicio));
  const [dados, setDados] = useState<Relatorio | null>(null);
  const [erro, setErro] = useState("");
  const [trancado, setTrancado] = useState("");
  const [carregando, setCarregando] = useState(false);

  async function buscar() {
    const isoDe = parseDateInput(de);
    const isoAte = parseDateInput(ate);
    if (!isoDe || !isoAte) {
      setErro("Informe as duas datas.");
      return;
    }
    setCarregando(true);
    setErro("");
    setTrancado("");
    setDados(null);
    try {
      const r = await api<Relatorio>("GET", `/api/owner/relatorio?de=${isoDe}&ate=${isoAte}`);
      setDados(r);
    } catch (e) {
      const msg = mensagemDeErro(e);
      if (msg.includes("plano pago")) setTrancado(msg);
      else setErro(msg);
    } finally {
      setCarregando(false);
    }
  }

  return (
    <Screen titulo="Relatórios" subtitulo="Receita concluída no período, por profissional e por serviço.">
      <div style={{ marginTop: 16 }}>
        <Campo id="rel-de" rotulo="De">
          <DateInput id="rel-de" value={de} onChange={setDe} />
        </Campo>
        <Campo id="rel-ate" rotulo="Até">
          <DateInput id="rel-ate" value={ate} onChange={setAte} />
        </Campo>
        <button type="button" class="btn-primary" style={{ marginTop: 16 }} disabled={carregando} onClick={buscar}>
          {carregando ? "Buscando..." : "Ver o período"}
        </button>
      </div>
      {erro && <div style={{ marginTop: 16 }}><ErrorState texto={erro} onRetry={buscar} /></div>}
      {trancado && (
        <article class="aviso-plano" style={{ marginTop: 16 }}>
          <p style={{ margin: 0, fontWeight: 700 }}>Relatório do plano pago</p>
          <p style={{ margin: "8px 0 0" }}>{trancado}</p>
        </article>
      )}
      {dados && dados.por_profissional.length === 0 && dados.por_servico.length === 0 && (
        <div style={{ marginTop: 16 }}>
          <EmptyState titulo="Nada concluído neste período" texto="Quando um atendimento for concluído, a receita aparece aqui." />
        </div>
      )}
      {dados && (dados.por_profissional.length > 0 || dados.por_servico.length > 0) && (
        <div class="pilha">
          <article class="card" style={{ textAlign: "center" }}>
            <p class="font-mono" style={{ margin: 0, fontSize: 32, fontWeight: 700 }}>{formatBRL(dados.receita)}</p>
            <p style={{ margin: "4px 0 0", color: "#57534C" }}>no período</p>
          </article>
          <h2 style={{ fontSize: 18, margin: "8px 0 0" }}>Por profissional</h2>
          {dados.por_profissional.map((f) => (
            <article key={f.nome} class="card" style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <span>{f.nome} · {f.atendimentos} {f.atendimentos === 1 ? "atendimento" : "atendimentos"}</span>
              <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(f.receita)}</span>
            </article>
          ))}
          <h2 style={{ fontSize: 18, margin: "8px 0 0" }}>Por serviço</h2>
          {dados.por_servico.map((f) => (
            <article key={`s-${f.nome}`} class="card" style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <span>{f.nome} · {f.atendimentos}</span>
              <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(f.receita)}</span>
            </article>
          ))}
        </div>
      )}
    </Screen>
  );
}
