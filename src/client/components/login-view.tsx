/** Entrada do dono: conta ou PIN, com o nome do salão na tela. */
import { useEffect, useState } from "preact/hooks";
import { api, mensagemDeErro, setToken } from "../api";
import { Aviso, Campo } from "./ui/states";

export function LoginView(props: { onLogin: (tenant: string) => void }) {
  const [modo, setModo] = useState<"pin" | "conta">("conta");
  const [recuperar, setRecuperar] = useState(false);
  const [nomeSalao, setNomeSalao] = useState("");
  const [nomeNovo, setNomeNovo] = useState("");
  const [pin, setPin] = useState("");
  const [email, setEmail] = useState("");
  const [senha, setSenha] = useState("");
  const [novaSenha, setNovaSenha] = useState("");
  const [cadastro, setCadastro] = useState(false);
  const [criarPin, setCriarPin] = useState(false);
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [carregando, setCarregando] = useState(false);

  useEffect(() => {
    api<{ shopName?: string; nome?: string }>("GET", "/api/public/auth-config")
      .then((d) => setNomeSalao((d.shopName || d.nome || "").trim()))
      .catch(() => {});
  }, []);

  async function entrarPin() {
    setErro("");
    setOk("");
    setCarregando(true);
    try {
      if (criarPin) await api("POST", "/api/owner/setup", { pin });
      const d = await api<{ token: string; tenant: string }>("POST", "/api/owner/login", { pin });
      setToken(d.token, d.tenant);
      props.onLogin(d.tenant);
    } catch (e) {
      const msg = mensagemDeErro(e);
      if (msg.includes("Nenhum PIN criado")) {
        setCriarPin(true);
        setErro("Crie o PIN do salão, de 4 a 8 dígitos. Só na primeira vez.");
      } else {
        setErro(msg);
      }
    } finally {
      setCarregando(false);
    }
  }

  async function entrarConta() {
    setErro("");
    setOk("");
    setCarregando(true);
    try {
      const path = cadastro ? "/api/auth/cadastro" : "/api/auth/login";
      const body = cadastro ? { email, senha, nome_salao: nomeNovo } : { email, senha };
      const d = await api<{ token: string; tenant: string }>("POST", path, body);
      setToken(d.token, d.tenant);
      props.onLogin(d.tenant);
    } catch (e) {
      setErro(mensagemDeErro(e));
    } finally {
      setCarregando(false);
    }
  }

  async function criarSenhaNova() {
    setErro("");
    setOk("");
    setCarregando(true);
    try {
      await api("POST", "/api/auth/recuperar", { email, pin, senha: novaSenha });
      setSenha(novaSenha);
      setNovaSenha("");
      setPin("");
      setRecuperar(false);
      setOk("Senha nova pronta. Entre com a conta.");
    } catch (e) {
      setErro(mensagemDeErro(e));
    } finally {
      setCarregando(false);
    }
  }

  function digito(n: string) {
    setPin((p) => (p + n).replace(/\D/g, "").slice(0, 8));
  }

  return (
    <div class="shell">
      <p class="marca">facin</p>
      <h1 class="titulo" style={{ marginTop: 18 }}>{nomeSalao || "Seu salão"}</h1>
      <p class="subtitulo">Painel de quem cuida da agenda, dos clientes e do caixa.</p>

      <div class="acoes" style={{ marginTop: 20 }}>
        <button
          type="button"
          class="btn-secondary"
          style={{ background: modo === "conta" ? "#E3F1EA" : undefined, borderColor: modo === "conta" ? "#12663D" : undefined }}
          onClick={() => { setModo("conta"); setRecuperar(false); setErro(""); }}
        >
          Conta
        </button>
        <button
          type="button"
          class="btn-secondary"
          style={{ background: modo === "pin" ? "#E3F1EA" : undefined, borderColor: modo === "pin" ? "#12663D" : undefined }}
          onClick={() => { setModo("pin"); setRecuperar(false); setErro(""); }}
        >
          PIN
        </button>
      </div>

      {erro && <Aviso texto={erro} />}
      {ok && <Aviso texto={ok} tom="ok" />}

      {modo === "pin" && (
        <div style={{ marginTop: 16 }}>
          <Campo id="pin" rotulo={criarPin ? "Crie o PIN de acesso" : "PIN do salão"}>
            <input
              id="pin"
              class="field"
              inputMode="numeric"
              autoComplete="current-password"
              placeholder="••••"
              maxLength={8}
              value={pin}
              onInput={(e) => setPin((e.target as HTMLInputElement).value.replace(/\D/g, "").slice(0, 8))}
              onKeyDown={(e) => { if (e.key === "Enter") entrarPin(); }}
            />
          </Campo>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, marginTop: 12 }}>
            {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((n) => (
              <button key={n} type="button" class="btn-secondary" onClick={() => digito(n)}>{n}</button>
            ))}
            <button type="button" class="btn-secondary" onClick={() => setPin("")}>Limpar</button>
            <button type="button" class="btn-secondary" onClick={() => digito("0")}>0</button>
            <button type="button" class="btn-secondary" onClick={() => setPin((p) => p.slice(0, -1))}>Apagar</button>
          </div>
          <button type="button" class="btn-primary" style={{ marginTop: 16 }} disabled={carregando || pin.length < 4} onClick={entrarPin}>
            {carregando ? "Entrando..." : criarPin ? "Criar PIN e entrar" : "Entrar com o PIN"}
          </button>
          <p class="subtitulo" style={{ marginTop: 12 }}>O PIN abre este salão no celular, sem e-mail.</p>
        </div>
      )}

      {modo === "conta" && !recuperar && (
        <div style={{ marginTop: 16 }}>
          {cadastro && (
            <Campo id="nome-salao" rotulo="Nome do salão">
              <input
                id="nome-salao"
                class="field"
                placeholder="Ex.: Salão Beleza Luz"
              value={nomeNovo}
              onInput={(e) => setNomeNovo((e.target as HTMLInputElement).value)}
              />
            </Campo>
          )}
          <Campo id="email" rotulo="E-mail">
            <input
              id="email"
              class="field"
              inputMode="email"
              autoComplete="username"
              placeholder="voce@exemplo.com"
              value={email}
              onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
            />
          </Campo>
          <Campo id="senha" rotulo="Senha">
            <input
              id="senha"
              class="field"
              type="password"
              autoComplete={cadastro ? "new-password" : "current-password"}
              placeholder="Sua senha"
              value={senha}
              onInput={(e) => setSenha((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => { if (e.key === "Enter") entrarConta(); }}
            />
          </Campo>
          <button type="button" class="btn-primary" style={{ marginTop: 20 }} disabled={carregando || !email || !senha} onClick={entrarConta}>
            {carregando ? "Entrando..." : cadastro ? "Criar conta e entrar" : "Entrar com a conta"}
          </button>
          <button
            type="button"
            style={{ background: "none", border: "none", color: "#12663D", fontWeight: 600, marginTop: 8, cursor: "pointer", width: "100%", minHeight: 48 }}
            onClick={() => { setRecuperar(true); setErro(""); setOk(""); }}
          >
            Esqueci a senha
          </button>
          <button
            type="button"
            style={{ background: "none", border: "none", color: "#4A4640", fontWeight: 600, cursor: "pointer", width: "100%", minHeight: 48 }}
            onClick={() => { setCadastro(!cadastro); setErro(""); }}
          >
            {cadastro ? "Já tenho conta" : "Criar a conta do salão"}
          </button>
        </div>
      )}

      {modo === "conta" && recuperar && (
        <div style={{ marginTop: 16 }}>
          <p class="subtitulo">Para criar uma senha nova, confirme o e-mail e o PIN do salão.</p>
          <Campo id="email-recuperar" rotulo="E-mail da conta">
            <input id="email-recuperar" class="field" inputMode="email" value={email} onInput={(e) => setEmail((e.target as HTMLInputElement).value)} />
          </Campo>
          <Campo id="pin-recuperar" rotulo="PIN do salão">
            <input
              id="pin-recuperar"
              class="field"
              inputMode="numeric"
              maxLength={8}
              value={pin}
              onInput={(e) => setPin((e.target as HTMLInputElement).value.replace(/\D/g, "").slice(0, 8))}
            />
          </Campo>
          <Campo id="nova-senha" rotulo="Senha nova">
            <input
              id="nova-senha"
              class="field"
              type="password"
              autoComplete="new-password"
              value={novaSenha}
              onInput={(e) => setNovaSenha((e.target as HTMLInputElement).value)}
            />
          </Campo>
          <button type="button" class="btn-primary" style={{ marginTop: 20 }} disabled={carregando || pin.length < 4 || novaSenha.length < 6} onClick={criarSenhaNova}>
            {carregando ? "Salvando..." : "Criar senha nova"}
          </button>
          <button
            type="button"
            style={{ background: "none", border: "none", color: "#12663D", fontWeight: 600, marginTop: 8, cursor: "pointer", width: "100%", minHeight: 48 }}
            onClick={() => { setRecuperar(false); setErro(""); }}
          >
            Voltar para a conta
          </button>
        </div>
      )}

      <p style={{ marginTop: 28, textAlign: "center" }}>
        <a href="/" style={{ color: "#12663D", fontWeight: 600, minHeight: 48, display: "inline-flex", alignItems: "center" }}>
          Voltar para a página do salão
        </a>
      </p>
    </div>
  );
}
