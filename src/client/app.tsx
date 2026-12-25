/** Casca do painel: entra, escolhe o módulo, sai. */
import { useEffect, useState } from "preact/hooks";
import { api, getToken, setToken } from "./api";
import { LoginView } from "./components/login-view";
import { HojeView } from "./components/hoje-view";
import { AgendaView } from "./components/agenda-view";
import { ServicosView } from "./components/servicos-view";
import { ProfissionaisView } from "./components/profissionais-view";
import { ClientesView } from "./components/clientes-view";
import { ProdutosView } from "./components/produtos-view";
import { PacotesView } from "./components/pacotes-view";
import { CaixaView } from "./components/caixa-view";
import { LembretesView } from "./components/lembretes-view";
import { RetornoView } from "./components/retorno-view";
import { MessagesView } from "./components/messages-view";
import { SettingsView } from "./components/settings-view";
import { PlanoView } from "./components/plano-view";
import { RelatoriosView } from "./components/relatorios-view";
import { PlanoBanner } from "./components/plano-banner";
import { Skeleton } from "./components/ui/states";

const MODULOS = [
  { id: "hoje", nome: "Hoje" },
  { id: "agenda", nome: "Agenda" },
  { id: "servicos", nome: "Serviços" },
  { id: "profissionais", nome: "Profissionais" },
  { id: "clientes", nome: "Clientes" },
  { id: "produtos", nome: "Produtos" },
  { id: "pacotes", nome: "Pacotes" },
  { id: "caixa", nome: "Caixa" },
  { id: "relatorios", nome: "Relatórios" },
  { id: "plano", nome: "Plano" },
  { id: "lembretes", nome: "Lembretes" },
  { id: "retorno", nome: "Retorno" },
  { id: "mensagens", nome: "Mensagens" },
  { id: "ajustes", nome: "Ajustes" },
] as const;

type Modulo = (typeof MODULOS)[number]["id"];

export function App() {
  const [logado, setLogado] = useState(false);
  const [checando, setChecando] = useState(true);
  const [modulo, setModulo] = useState<Modulo>("hoje");
  const [nome, setNome] = useState("");

  useEffect(() => {
    // Sem token não há painel: não existe mais modo piloto aberto.
    api<{ hasPin: boolean }>("GET", "/api/owner/status")
      .then(() => {
        const token = getToken();
        if (token) setLogado(true);
        setChecando(false);
      })
      .catch(() => setChecando(false));
  }, []);

  useEffect(() => {
    if (!logado) return;
    api<{ nome?: string }>("GET", "/api/settings")
      .then((s) => { if (s.nome) setNome(s.nome); })
      .catch(() => {});
  }, [logado, modulo]);

  if (checando) {
    return (
      <div class="shell">
        <p class="marca">facin</p>
        <div style={{ marginTop: 24 }}><Skeleton linhas={2} /></div>
      </div>
    );
  }
  if (!logado) return <LoginView onLogin={() => setLogado(true)} />;

  return (
    <div class="shell">
      <header class="topo">
        <div>
          <p class="marca">facin</p>
          <p style={{ margin: "2px 0 0", fontWeight: 700, fontSize: 18 }}>{nome || "Salão"}</p>
        </div>
        <button
          type="button"
          class="btn-secondary sair"
          onClick={() => { setToken(null); setLogado(false); setNome(""); }}
        >
          Sair
        </button>
      </header>

      <nav class="modulos" aria-label="Módulos do salão">
        {MODULOS.map((item) => (
          <button
            key={item.id}
            type="button"
            class="modulo"
            aria-current={modulo === item.id ? "page" : undefined}
            onClick={() => setModulo(item.id)}
          >
            {item.nome}
          </button>
        ))}
      </nav>
      <PlanoBanner />

      {modulo === "hoje" && <HojeView />}
      {modulo === "agenda" && <AgendaView />}
      {modulo === "servicos" && <ServicosView />}
      {modulo === "profissionais" && <ProfissionaisView />}
      {modulo === "clientes" && <ClientesView />}
      {modulo === "produtos" && <ProdutosView />}
      {modulo === "pacotes" && <PacotesView />}
      {modulo === "caixa" && <CaixaView />}
      {modulo === "relatorios" && <RelatoriosView />}
      {modulo === "plano" && <PlanoView />}
      {modulo === "lembretes" && <LembretesView />}
      {modulo === "retorno" && <RetornoView />}
      {modulo === "mensagens" && <MessagesView />}
      {modulo === "ajustes" && <SettingsView />}
    </div>
  );
}
