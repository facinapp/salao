/** Página pública do salão: só mostra o que o negócio realmente tem. */
import { useEffect, useState } from "preact/hooks";
import { api, mensagemDeErro, type Servico, type Profissional } from "../api";
import { formatBRL, horariosAbertos } from "../lib/format";
import { ErrorState, Skeleton } from "../components/ui/states";

interface Loja {
  nome: string;
  whatsapp: string;
  endereco: string;
  horarios: Record<string, { aberto: boolean; inicio: string; fim: string }>;
  mostrar_marca?: boolean;
}

export function Ficha(props: { tenant?: string }) {
  const qs = props.tenant ? `?tenant=${encodeURIComponent(props.tenant)}` : "";
  const [loja, setLoja] = useState<Loja | null>(null);
  const [servicos, setServicos] = useState<Servico[]>([]);
  const [profissionais, setProfissionais] = useState<Profissional[]>([]);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (props.tenant === "") {
      setErro("Este link do salão está incompleto.");
      setCarregando(false);
      return;
    }
    let vivo = true;
    setCarregando(true);
    setErro("");
    Promise.all([
      api<Loja>("GET", `/api/public/loja${qs}`),
      api<{ servicos: Servico[] }>("GET", `/api/public/servicos${qs}`),
      api<{ profissionais: Profissional[] }>("GET", `/api/public/profissionais${qs}`),
    ])
      .then(([l, s, p]) => {
        if (!vivo) return;
        setLoja(l);
        setServicos(s.servicos ?? []);
        setProfissionais(p.profissionais ?? []);
        setCarregando(false);
      })
      .catch((e: unknown) => {
        if (!vivo) return;
        setErro(mensagemDeErro(e));
        setCarregando(false);
      });
    return () => { vivo = false; };
  }, [props.tenant, tick]);

  const nome = loja?.nome?.trim() ?? "";
  const telefone = loja?.whatsapp?.trim() ?? "";
  const endereco = loja?.endereco?.trim() ?? "";
  const horas = horariosAbertos(loja?.horarios);
  const agenda = `/agendar${qs}`;

  return (
    <div class="shell">
      <header>
        <p class="marca">facin</p>
        {nome && <h1 class="titulo" style={{ marginTop: 16 }}>{nome}</h1>}
        <p class="subtitulo">Escolha o serviço e o horário. No celular, sem cadastro.</p>
      </header>

      <a href={agenda} class="btn-primary" style={{ textDecoration: "none", marginTop: 20 }}>
        Agendar horário
      </a>

      {carregando && <div style={{ marginTop: 20 }}><Skeleton linhas={4} /></div>}
      {erro && (
        <div style={{ marginTop: 16 }}>
          <ErrorState texto={erro} onRetry={() => setTick((n) => n + 1)} />
        </div>
      )}

      {!carregando && !erro && servicos.length > 0 && (
        <section>
          <h2 class="titulo" style={{ fontSize: 20, marginTop: 28 }}>Serviços</h2>
          <div class="lista">
            {servicos.map((servico) => (
              <article key={servico.id} class="card">
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                  <div>
                    <p style={{ margin: 0, fontWeight: 600 }}>{servico.name}</p>
                    {servico.description?.trim() && (
                      <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{servico.description}</p>
                    )}
                    {servico.duration > 0 && (
                      <p style={{ margin: "8px 0 0", color: "#57534C", fontSize: 14 }}>{servico.duration} min</p>
                    )}
                  </div>
                  <p class="font-mono" style={{ margin: 0, fontWeight: 700, whiteSpace: "nowrap" }}>{formatBRL(servico.price)}</p>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {!carregando && !erro && profissionais.length > 0 && (
        <section>
          <h2 class="titulo" style={{ fontSize: 20, marginTop: 28 }}>Profissionais</h2>
          <div class="lista">
            {profissionais.map((prof) => (
              <article key={prof.id} class="card">
                <p style={{ margin: 0, fontWeight: 600 }}>{prof.name}</p>
                {prof.title?.trim() && <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{prof.title}</p>}
              </article>
            ))}
          </div>
        </section>
      )}

      {!carregando && !erro && (endereco || telefone) && (
        <section>
          <h2 class="titulo" style={{ fontSize: 20, marginTop: 28 }}>Onde estamos</h2>
          <article class="card" style={{ marginTop: 12 }}>
            {endereco && <p style={{ margin: 0 }}>{endereco}</p>}
            {telefone && (
              <p style={{ margin: endereco ? "8px 0 0" : 0 }}>
                <a href={`tel:${telefone.replace(/\D/g, "")}`} style={{ color: "#12663D", fontWeight: 600 }}>{telefone}</a>
              </p>
            )}
          </article>
        </section>
      )}

      {!carregando && !erro && horas.length > 0 && (
        <section>
          <h2 class="titulo" style={{ fontSize: 20, marginTop: 28 }}>Horários</h2>
          <div class="lista">
            {horas.map((h) => (
              <article key={h.dia} class="card" style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                <span style={{ fontWeight: 600 }}>{h.dia}</span>
                <span class="font-mono">{h.texto}</span>
              </article>
            ))}
          </div>
        </section>
      )}

      <footer style={{ marginTop: 36, paddingTop: 16, borderTop: "1px solid #D4CEC2", color: "#57534C", fontSize: 14 }}>
        {loja && loja.mostrar_marca !== false && <p style={{ margin: "0 0 8px", fontWeight: 600, color: "#12663D" }}>Agendamento feito com o facin</p>}
        <p style={{ margin: 0 }}>Horários e serviços deste salão, no celular.</p>
        <p style={{ margin: "12px 0 0", display: "flex", gap: 16 }}>
          <a href="/privacidade" style={{ color: "#12663D", minHeight: 48, display: "inline-flex", alignItems: "center" }}>Privacidade</a>
          <a href="/painel" style={{ color: "#12663D", minHeight: 48, display: "inline-flex", alignItems: "center" }}>Painel do salão</a>
        </p>
      </footer>
    </div>
  );
}
