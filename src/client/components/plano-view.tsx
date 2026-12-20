/** Ativação manual do plano. Os valores são proposta, sem cobrança. */
import { useState } from "preact/hooks";
import { api, mensagemDeErro } from "../api";
import { formatBRL } from "../lib/format";
import { usePlano, type EstadoPlano } from "./plano-banner";
import { Aviso, Campo, ErrorState, Screen } from "./ui/states";
import { AssinarThelinkpays, useThelinkpays } from "./assinar-thelinkpays";

export function PlanoView() {
  const tlp = useThelinkpays();
  const carga = usePlano();
  const [rascunho, setRascunho] = useState<{ usuarios: number; unidades: number } | null>(null);
  const [aviso, setAviso] = useState("");
  const [ok, setOk] = useState("");
  const [salvando, setSalvando] = useState(false);
  const estado = carga.data;
  const usuarios = rascunho?.usuarios ?? estado?.usuariosExtras ?? 0;
  const unidades = rascunho?.unidades ?? estado?.unidadesExtras ?? 0;

  async function salvar(plano: "gratis" | "pago") {
    setSalvando(true);
    setAviso("");
    setOk("");
    try {
      await api<EstadoPlano>("POST", "/api/owner/plano", {
        plano,
        usuarios_extras: usuarios,
        unidades_extras: unidades,
      });
      setRascunho(null);
      setOk(plano === "pago" ? "Plano pago marcado. Nenhuma cobrança foi feita." : "Voltou para o grátis. Nenhuma cobrança foi feita.");
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    } finally {
      setSalvando(false);
    }
  }

  const p = estado?.propostas;

  return (
    <Screen titulo="Plano" subtitulo="O movimento do mês e o que o plano pago destrava. Os preços abaixo são proposta.">
      {carga.erro && !estado && <div style={{ marginTop: 16 }}><ErrorState texto={carga.erro} onRetry={carga.recarregar} /></div>}
      {aviso && <Aviso texto={aviso} />}
      {ok && <Aviso texto={ok} tom="ok" />}
      {estado && p && (
        <>
          <AssinarThelinkpays estado={tlp} />
          <h2 style={{ fontSize: 18, margin: "8px 0 12px" }}>O que o grátis já faz</h2>
          <article class="card">
            <p style={{ margin: 0 }}>Página do salão, agendamento em 3 passos, agenda do dia, serviços, profissionais, clientes e o caixa de um dia.</p>
            <p style={{ margin: "8px 0 0", color: "#57534C" }}>
              {estado.usuariosInclusos} acesso no painel.
              {estado.plano === "pago" ? ` Mais ${estado.usuariosExtras} acessos extras.` : ""}
              {estado.plano === "pago" && estado.unidadesExtras > 0 ? " Segunda unidade marcada." : ""}
            </p>
          </article>

          <h2 style={{ fontSize: 18, margin: "22px 0 12px" }}>O que o pago destrava</h2>
          <div class="lista">
            {[
              "Resumo de receita por período, por profissional e por serviço.",
              "Fechamento de vários dias e comissão detalhada.",
              "Lista de espera que entra na agenda quando abre vaga.",
              "Venda no balcão com estoque.",
              "A frase do facin sai das páginas públicas.",
            ].map((item) => (
              <article key={item} class="card"><p style={{ margin: 0 }}>{item}</p></article>
            ))}
          </div>

          {!tlp?.ligado && (<>
          <h2 style={{ fontSize: 18, margin: "22px 0 12px" }}>Proposta de preço</h2>
          <article class="card">
            <p style={{ margin: 0, fontWeight: 700 }}>Ainda não cobramos.</p>
            <p style={{ margin: "8px 0 0" }}>Plano pago: {formatBRL(p.pagoMensal)} por mês. No ano, a proposta equivale a {formatBRL(p.anualMensal)} por mês.</p>
            <p style={{ margin: "8px 0 0" }}>Plano de equipe, até {p.equipeAteProfissionais} profissionais: {formatBRL(p.equipeMensal)} por mês, ou {formatBRL(p.equipeAnualMensal)} por mês no ano.</p>
            <p style={{ margin: "8px 0 0" }}>Acesso extra no painel: {formatBRL(p.usuarioExtraMensal)} por mês. Segunda unidade: {formatBRL(p.segundaUnidadeMensal)} por mês.</p>
            <p style={{ margin: "8px 0 0", color: "#57534C" }}>Não há pacote de agendamentos avulsos. No pago, a agenda não tem teto.</p>
          </article>

          <h2 style={{ fontSize: 18, margin: "22px 0 12px" }}>Ativação manual</h2>
          <Campo id="acessos" rotulo="Acessos extras">
            <input id="acessos" class="field" inputMode="numeric" type="number" min={0} max={30} value={usuarios} onInput={(ev) => setRascunho({ usuarios: Number((ev.target as HTMLInputElement).value), unidades })} />
          </Campo>
          <Campo id="unidade" rotulo="Segunda unidade">
            <select id="unidade" class="field" value={unidades} onChange={(ev) => setRascunho({ usuarios, unidades: Number((ev.target as HTMLSelectElement).value) })}>
              <option value={0}>Não</option>
              <option value={1}>Sim</option>
            </select>
          </Campo>
          <div class="acoes">
            {estado.plano === "gratis" ? (
              <button type="button" class="btn-primary" disabled={salvando} onClick={() => salvar("pago")}>
                {salvando ? "Salvando..." : "Marcar plano pago"}
              </button>
            ) : (
              <button type="button" class="btn-secondary" disabled={salvando} onClick={() => salvar("gratis")}>
                {salvando ? "Salvando..." : "Voltar para o grátis"}
              </button>
            )}
          </div>
          <p class="subtitulo">Marcar o plano não gera boleto nem Pix. A cobrança espera a decisão do valor.</p>
          </>)}
        </>
      )}
    </Screen>
  );
}
