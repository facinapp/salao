/** Plano do salão. O pago vem da assinatura no thelinkpays ou do suporte. */
import { formatBRL } from "../lib/format";
import { usePlano } from "./plano-banner";
import { ErrorState, Screen } from "./ui/states";
import { AssinarThelinkpays, useThelinkpays } from "./assinar-thelinkpays";

export function PlanoView() {
  const tlp = useThelinkpays();
  const carga = usePlano();
  const estado = carga.data;

  const p = estado?.propostas;

  return (
    <Screen titulo="Plano" subtitulo="O movimento do mês e o que o plano pago destrava. Os preços abaixo são proposta.">
      {carga.erro && !estado && <div style={{ marginTop: 16 }}><ErrorState texto={carga.erro} onRetry={carga.recarregar} /></div>}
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

          <article class="card" style={{ marginTop: 16 }}>
            <p style={{ margin: 0 }}>O plano pago é ativado pela assinatura no thelinkpays ou pelo suporte do facin. O painel não marca o plano sozinho.</p>
          </article>
          </>)}
        </>
      )}
    </Screen>
  );
}
