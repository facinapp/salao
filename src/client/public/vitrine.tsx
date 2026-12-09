/** Página pública de um salão — /p/<slug>. Um link por empresa. */
import { useEffect, useState } from "preact/hooks";
import { api, type Servico, type Profissional } from "../api";

function formatBRL(value: number): string {
  return (value ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function slugFromPath(): string {
  const parts = window.location.pathname.split("/").filter(Boolean);
  return parts[0] === "p" ? (parts[1] ?? "") : "";
}

export function Vitrine() {
  const slug = slugFromPath();
  const qs = slug ? `?tenant=${encodeURIComponent(slug)}` : "";
  const [nome, setNome] = useState("");
  const [servicos, setServicos] = useState<Servico[]>([]);
  const [profissionais, setProfissionais] = useState<Profissional[]>([]);
  const [erro, setErro] = useState("");

  useEffect(() => {
    if (!slug) {
      setErro("Link do salão incompleto.");
      return;
    }
    api<{ nome: string }>("GET", `/api/public/loja${qs}`)
      .then((d) => setNome(d.nome || slug))
      .catch((e) => setErro(e.message));
    api<{ servicos: Servico[] }>("GET", `/api/public/servicos${qs}`)
      .then((d) => setServicos(d.servicos))
      .catch((e) => setErro(e.message));
    api<{ profissionais: Profissional[] }>("GET", `/api/public/profissionais${qs}`)
      .then((d) => setProfissionais(d.profissionais))
      .catch(() => {});
  }, []);

  return (
    <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px", minHeight: "100dvh" }}>
      <header style={{ padding: "24px 0 8px" }}>
        <p style={{ margin: 0, fontWeight: 700, fontSize: 28, color: "#12663D", letterSpacing: "-0.02em" }}>facin.app</p>
        <h1 style={{ margin: "12px 0 8px", fontSize: 32, lineHeight: 1.15, letterSpacing: "-0.02em" }}>{nome || "Salão"}</h1>
        <p style={{ margin: 0, color: "#4A4640", fontSize: 16 }}>
          Escolha o serviço, a profissional e o horário. No celular, sem cadastro.
        </p>
      </header>

      <a href={`/agendar${qs}`} class="btn-primary" style={{ textDecoration: "none", margin: "20px 0" }}>
        Agendar horário
      </a>

      {erro && <p style={{ color: "#8B1D1D" }}>{erro}</p>}

      <h2 style={{ fontSize: 19, margin: "28px 0 12px" }}>Serviços</h2>
      {servicos.map((servico) => (
        <div key={servico.id} class="card" style={{ marginBottom: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
            <div>
              <p style={{ margin: 0, fontWeight: 600, fontSize: 16 }}>{servico.name}</p>
              <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{servico.description}</p>
              <p style={{ margin: "8px 0 0", color: "#57534C", fontSize: 14 }}>{servico.duration} min</p>
            </div>
            <p class="font-mono" style={{ margin: 0, fontWeight: 700, whiteSpace: "nowrap" }}>
              {formatBRL(servico.price)}
            </p>
          </div>
        </div>
      ))}

      <h2 style={{ fontSize: 19, margin: "28px 0 12px" }}>Profissionais</h2>
      {profissionais.map((prof) => (
        <div key={prof.id} class="card" style={{ marginBottom: 12 }}>
          <p style={{ margin: 0, fontWeight: 600 }}>{prof.name}</p>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{prof.title}</p>
        </div>
      ))}

      <footer style={{ marginTop: 32, paddingTop: 16, borderTop: "1px solid #D4CEC2", color: "#57534C", fontSize: 14 }}>
        <p style={{ margin: 0 }}>salao.facin.app é a plataforma de agendamento e gestão para salões de beleza e estética.</p>
        <p style={{ margin: "8px 0 0" }}>
          <a href="/privacidade" style={{ color: "#12663D" }}>Política de Privacidade</a>
        </p>
      </footer>
    </div>
  );
}
