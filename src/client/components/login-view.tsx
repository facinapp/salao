/** Login do dono — PIN (teclado numérico) ou conta (Google / e-mail e senha). */
import { useState } from "preact/hooks";
import { api, setToken } from "../api";

export function LoginView(props: { onLogin: (tenant: string) => void }) {
  const [modo, setModo] = useState<"pin" | "conta">("pin");
  const [pin, setPin] = useState("");
  const [email, setEmail] = useState("");
  const [senha, setSenha] = useState("");
  const [nomeSalao, setNomeSalao] = useState("");
  const [cadastro, setCadastro] = useState(false);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(false);
  const [criarPin, setCriarPin] = useState(false);

  async function entrarPin() {
    setErro("");
    setCarregando(true);
    try {
      if (criarPin) {
        await api("POST", "/api/owner/setup", { pin });
      }
      const d = await api<{ token: string; tenant: string }>("POST", "/api/owner/login", { pin });
      setToken(d.token, d.tenant);
      props.onLogin(d.tenant);
    } catch (e) {
      const msg = (e as Error).message;
      if (msg.includes("Nenhum PIN criado")) {
        setCriarPin(true);
        setErro("Crie o PIN de acesso do painel (4 a 8 dígitos). Só a primeira vez.");
      } else {
        setErro(msg);
      }
    } finally {
      setCarregando(false);
    }
  }

  async function entrarConta() {
    setErro("");
    setCarregando(true);
    try {
      const path = cadastro ? "/api/auth/cadastro" : "/api/auth/login";
      const body = cadastro
        ? { email, senha, nome_salao: nomeSalao }
        : { email, senha };
      const d = await api<{ token: string; tenant: string }>("POST", path, body);
      setToken(d.token, d.tenant);
      props.onLogin(d.tenant);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  return (
    <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px" }}>
      <p style={{ fontWeight: 700, fontSize: 28, color: "#12663D", margin: "24px 0 4px" }}>facin</p>
      <h1 style={{ fontSize: 28, margin: "0 0 4px" }}>Painel do dono</h1>
      <p style={{ color: "#57534C", margin: "0 0 20px" }}>
        Entre com o PIN do salao ou com a sua conta.
      </p>

      <div style={{ display: "flex", gap: 8, marginBottom: 20 }}>
        <button
          class="btn-secondary"
          style={{ background: modo === "pin" ? "#E3F1EA" : undefined, borderColor: modo === "pin" ? "#12663D" : undefined }}
          onClick={() => setModo("pin")}
        >
          PIN
        </button>
        <button
          class="btn-secondary"
          style={{ background: modo === "conta" ? "#E3F1EA" : undefined, borderColor: modo === "conta" ? "#12663D" : undefined }}
          onClick={() => setModo("conta")}
        >
          Conta
        </button>
      </div>

      {erro && (
        <p style={{ color: "#8B1D1D", background: "#FBE6E4", border: "1px solid #C8524B", borderRadius: 12, padding: 12 }}>
          {erro}
        </p>
      )}

      {modo === "pin" && (
        <div>
          <label class="label" htmlFor="pin">{criarPin ? "Crie o PIN de acesso" : "PIN de acesso"}</label>
          <input
            id="pin"
            class="field"
            inputMode="numeric"
            placeholder="••••"
            maxLength={8}
            value={pin}
            onInput={(e) => setPin((e.target as HTMLInputElement).value.replace(/\D/g, "").slice(0, 8))}
            onKeyDown={(e) => {
              if (e.key === "Enter") entrarPin();
            }}
          />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, marginTop: 12 }}>
            {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
              <button
                key={n}
                class="btn-secondary"
                onClick={() => setPin((p) => (p + String(n)).slice(0, 8))}
              >
                {n}
              </button>
            ))}
            <button class="btn-secondary" onClick={() => setPin("")}>Limpar</button>
            <button class="btn-secondary" onClick={() => setPin((p) => (p + "0").slice(0, 8))}>0</button>
            <button class="btn-secondary" onClick={() => setPin((p) => p.slice(0, -1))}>Apagar</button>
          </div>
          <button class="btn-primary" style={{ marginTop: 16 }} disabled={carregando || pin.length < 4} onClick={entrarPin}>
            {carregando ? "Entrando..." : criarPin ? "Criar PIN e entrar" : "Entrar"}
          </button>
        </div>
      )}

      {modo === "conta" && (
        <div>
          {cadastro && (
            <div style={{ marginBottom: 16 }}>
              <label class="label" htmlFor="nome-salao">Nome do salão</label>
              <input
                id="nome-salao"
                class="field"
                placeholder="Ex.: Salão Beleza Luz"
                value={nomeSalao}
                onInput={(e) => setNomeSalao((e.target as HTMLInputElement).value)}
              />
            </div>
          )}
          <label class="label" htmlFor="email">E-mail</label>
          <input
            id="email"
            class="field"
            inputMode="email"
            placeholder="voce@exemplo.com"
            value={email}
            onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
          />
          <div style={{ marginTop: 16 }}>
            <label class="label" htmlFor="senha">Senha</label>
            <input
              id="senha"
              class="field"
              type="password"
              placeholder="Sua senha"
              value={senha}
              onInput={(e) => setSenha((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") entrarConta();
              }}
            />
          </div>
          <button class="btn-primary" style={{ marginTop: 20 }} disabled={carregando} onClick={entrarConta}>
            {carregando ? "Entrando..." : cadastro ? "Criar conta e entrar" : "Entrar"}
          </button>
          <button
            style={{ background: "none", border: "none", color: "#12663D", fontWeight: 600, marginTop: 16, cursor: "pointer", width: "100%" }}
            onClick={() => { setCadastro(!cadastro); setErro(""); }}
          >
            {cadastro ? "Já tenho conta" : "Criar conta do salão"}
          </button>
        </div>
      )}

      <p style={{ marginTop: 24, textAlign: "center", color: "#57534C", fontSize: 14 }}>
        <a href="/" style={{ color: "#12663D" }}>Voltar para a pagina do salao</a>
      </p>
    </div>
  );
}
