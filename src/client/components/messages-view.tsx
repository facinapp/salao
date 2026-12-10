/** Avisos para as clientes, enviados no WhatsApp por você. */
import { useState } from "preact/hooks";
import { api, mensagemDeErro } from "../api";
import { useAsync } from "../lib/use-async";
import { Aviso, Campo, EmptyState, ErrorState, Screen, Skeleton } from "./ui/states";

interface Mensagem {
  id: number;
  titulo: string;
  mensagem: string;
  envios: number;
  enviados: number;
}

interface Envio {
  id: number;
  cliente_name: string;
  status: string;
  mensagem: string;
  whatsapp_link: string;
}

export function MessagesView() {
  const carga = useAsync(() => api<{ mensagens: Mensagem[] }>("GET", "/api/mensagens"), []);
  const [titulo, setTitulo] = useState("");
  const [texto, setTexto] = useState("");
  const [criando, setCriando] = useState(false);
  const [aberta, setAberta] = useState<null | { id: number; titulo: string; envios: Envio[] }>(null);
  const [aviso, setAviso] = useState("");
  const [salvando, setSalvando] = useState(false);
  const lista = carga.data?.mensagens ?? [];

  async function criar() {
    setSalvando(true);
    setAviso("");
    try {
      await api("POST", "/api/mensagens", { titulo, mensagem: texto });
      setTitulo("");
      setTexto("");
      setCriando(false);
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    } finally {
      setSalvando(false);
    }
  }

  async function abrir(id: number, tituloMsg: string) {
    setAviso("");
    try {
      const d = await api<{ envios: Envio[] }>("GET", `/api/mensagens/${id}`);
      setAberta({ id, titulo: tituloMsg, envios: d.envios });
    } catch (e) {
      setAviso(mensagemDeErro(e));
    }
  }

  async function marcar(mensagemId: number, envioId: number) {
    setAviso("");
    try {
      await api("POST", `/api/mensagens/${mensagemId}/envios/${envioId}/enviado`);
      if (aberta) await abrir(mensagemId, aberta.titulo);
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    }
  }

  async function apagar(id: number) {
    setAviso("");
    try {
      await api("DELETE", `/api/mensagens/${id}`);
      setAberta(null);
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    }
  }

  return (
    <Screen titulo="Mensagens" subtitulo="Escreva o aviso. O WhatsApp só abre quando você toca.">
      <button type="button" class="btn-primary" style={{ marginTop: 16 }} onClick={() => setCriando(true)}>
        Nova mensagem
      </button>
      {aviso && <Aviso texto={aviso} />}
      {criando && (
        <div class="card" style={{ marginTop: 16 }}>
          <p style={{ margin: "0 0 12px", color: "#57534C", fontSize: 14 }}>
            Use {"{nome}"} no lugar do primeiro nome. Nada é enviado sozinho.
          </p>
          <Campo id="msg-titulo" rotulo="Título">
            <input id="msg-titulo" class="field" value={titulo} onInput={(e) => setTitulo((e.target as HTMLInputElement).value)} />
          </Campo>
          <Campo id="msg-texto" rotulo="Mensagem">
            <textarea
              id="msg-texto"
              class="field"
              style={{ height: 104, padding: 12 }}
              value={texto}
              onInput={(e) => setTexto((e.target as HTMLTextAreaElement).value)}
            />
          </Campo>
          <div class="acoes">
            <button type="button" class="btn-secondary" onClick={() => setCriando(false)}>Fechar</button>
            <button type="button" class="btn-primary" disabled={salvando || !titulo.trim() || !texto.trim()} onClick={criar}>
              {salvando ? "Criando..." : "Criar mensagem"}
            </button>
          </div>
        </div>
      )}
      {carga.carregando && !carga.data && <Skeleton />}
      {carga.erro && !carga.data && <div style={{ marginTop: 16 }}><ErrorState texto={carga.erro} onRetry={carga.recarregar} /></div>}
      {carga.data && lista.length === 0 && !criando && (
        <div style={{ marginTop: 16 }}>
          <EmptyState
            titulo="Nenhuma mensagem"
            texto="Um aviso de feriado ou de vaga extra começa por aqui."
            acao="Escrever a primeira"
            onAcao={() => setCriando(true)}
          />
        </div>
      )}
      <div class="lista">
        {lista.map((m) => (
          <button key={m.id} type="button" class="item" onClick={() => abrir(m.id, m.titulo)}>
            <p style={{ margin: 0, fontWeight: 600 }}>{m.titulo}</p>
            <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{m.enviados ?? 0} de {m.envios ?? 0} enviados</p>
          </button>
        ))}
      </div>
      {aberta && (
        <div class="card" style={{ marginTop: 16 }}>
          <p style={{ margin: 0, fontWeight: 700 }}>{aberta.titulo}</p>
          {aberta.envios.length === 0 && <p style={{ color: "#57534C" }}>Nenhuma cliente nesta mensagem.</p>}
          {aberta.envios.map((env) => (
            <div key={env.id} style={{ borderTop: "1px solid #D4CEC2", padding: "12px 0" }}>
              <p style={{ margin: 0, fontWeight: 600 }}>{env.cliente_name}</p>
              <p style={{ margin: "4px 0", color: "#4A4640", fontSize: 14 }}>{env.mensagem}</p>
              {env.status === "enviado" ? (
                <span class="pill" style={{ background: "#E3F1EA", color: "#0D4F2F" }}>Enviado</span>
              ) : (
                <div class="acoes">
                  <a href={env.whatsapp_link} target="_blank" rel="noreferrer" class="btn-primary" style={{ textDecoration: "none" }}>
                    Abrir no WhatsApp
                  </a>
                  <button type="button" class="btn-secondary" onClick={() => marcar(aberta.id, env.id)}>Marcar enviado</button>
                </div>
              )}
            </div>
          ))}
          <div class="acoes">
            <button type="button" class="btn-secondary" onClick={() => apagar(aberta.id)}>Apagar</button>
            <button type="button" class="btn-secondary" onClick={() => setAberta(null)}>Fechar</button>
          </div>
        </div>
      )}
    </Screen>
  );
}
