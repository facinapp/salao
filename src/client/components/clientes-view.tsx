/** Clientes: lista, ficha, pacotes e cadastro. */
import { useState } from "preact/hooks";
import { api, mensagemDeErro, type Cliente } from "../api";
import { formatDateInput } from "./date-input";
import { useAsync } from "../lib/use-async";
import { Aviso, Campo, EmptyState, ErrorState, Screen, Skeleton } from "./ui/states";

interface PacoteCliente {
  pacote_nome: string;
  creditos_restantes: number;
  valido_ate: string;
}

const NOVO = { name: "", phone: "", email: "" };

export function ClientesView() {
  const carga = useAsync(() => api<{ clientes: Cliente[] }>("GET", "/api/owner/clientes"), []);
  const [aberto, setAberto] = useState<Cliente | null>(null);
  const [pacotes, setPacotes] = useState<PacoteCliente[]>([]);
  const [criando, setCriando] = useState(false);
  const [form, setForm] = useState(NOVO);
  const [aviso, setAviso] = useState("");
  const [salvando, setSalvando] = useState(false);

  async function abrir(cliente: Cliente) {
    setAberto({ ...cliente });
    setCriando(false);
    setAviso("");
    try {
      const p = await api<{ pacotes: PacoteCliente[] }>("GET", `/api/owner/clientes/${cliente.id}/pacotes`);
      setPacotes(p.pacotes);
    } catch (e) {
      setAviso(mensagemDeErro(e));
      setPacotes([]);
    }
  }

  async function criar() {
    setSalvando(true);
    setAviso("");
    try {
      await api("POST", "/api/owner/clientes", form);
      setForm(NOVO);
      setCriando(false);
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    } finally {
      setSalvando(false);
    }
  }

  async function salvar() {
    if (!aberto) return;
    setSalvando(true);
    setAviso("");
    try {
      await api("PUT", `/api/owner/clientes/${aberto.id}`, aberto);
      await api("POST", `/api/owner/clientes/${aberto.id}/opt-out`, { nao_receber_whatsapp: Boolean(aberto.nao_receber_whatsapp) });
      setAberto(null);
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    } finally {
      setSalvando(false);
    }
  }

  async function apagar() {
    if (!aberto) return;
    try {
      await api("DELETE", `/api/owner/clientes/${aberto.id}`);
      setAberto(null);
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    }
  }

  const lista = carga.data?.clientes ?? [];

  return (
    <Screen titulo="Clientes" subtitulo="Quem volta é o que mantém a cadeira ocupada.">
      <button type="button" class="btn-primary" style={{ marginTop: 16 }} onClick={() => { setCriando(true); setAberto(null); }}>
        Nova cliente
      </button>
      {aviso && <Aviso texto={aviso} />}
      {criando && (
        <div class="card" style={{ marginTop: 16 }}>
          <Campo id="cl-nome" rotulo="Nome">
            <input id="cl-nome" class="field" value={form.name} onInput={(e) => setForm({ ...form, name: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="cl-tel" rotulo="Telefone com DDD">
            <input id="cl-tel" class="field" inputMode="tel" value={form.phone} onInput={(e) => setForm({ ...form, phone: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="cl-email" rotulo="E-mail (opcional)">
            <input id="cl-email" class="field" inputMode="email" value={form.email} onInput={(e) => setForm({ ...form, email: (e.target as HTMLInputElement).value })} />
          </Campo>
          <div class="acoes">
            <button type="button" class="btn-secondary" onClick={() => setCriando(false)}>Fechar</button>
            <button type="button" class="btn-primary" disabled={salvando || !form.name.trim() || !form.phone.trim()} onClick={criar}>Cadastrar</button>
          </div>
        </div>
      )}
      {carga.carregando && !carga.data && <Skeleton />}
      {carga.erro && !carga.data && <div style={{ marginTop: 16 }}><ErrorState texto={carga.erro} onRetry={carga.recarregar} /></div>}
      {carga.data && lista.length === 0 && !criando && (
        <div style={{ marginTop: 16 }}>
          <EmptyState
            titulo="Nenhuma cliente por aqui"
            texto="O primeiro agendamento já cria a ficha. Você também pode cadastrar agora."
            acao="Cadastrar cliente"
            onAcao={() => setCriando(true)}
          />
        </div>
      )}
      <div class="lista">
        {lista.map((c) => (
          <button key={c.id} type="button" class="item" onClick={() => abrir(c)}>
            <p style={{ margin: 0, fontWeight: 600 }}>{c.name}</p>
            <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{c.phone}</p>
          </button>
        ))}
      </div>
      {aberto && (
        <div class="card" style={{ marginTop: 16 }}>
          <Campo id="cl-edit-nome" rotulo="Nome">
            <input id="cl-edit-nome" class="field" value={aberto.name} onInput={(e) => setAberto({ ...aberto, name: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="cl-edit-tel" rotulo="Telefone">
            <input id="cl-edit-tel" class="field" value={aberto.phone} onInput={(e) => setAberto({ ...aberto, phone: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="cl-edit-email" rotulo="E-mail">
            <input id="cl-edit-email" class="field" value={aberto.email ?? ""} onInput={(e) => setAberto({ ...aberto, email: (e.target as HTMLInputElement).value })} />
          </Campo>
          <label style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 16, minHeight: 48, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={Boolean(aberto.nao_receber_whatsapp)}
              onChange={(e) => setAberto({ ...aberto, nao_receber_whatsapp: (e.target as HTMLInputElement).checked ? 1 : 0 })}
              style={{ width: 20, height: 20, accentColor: "#12663D" }}
            />
            <span>Não receber WhatsApp</span>
          </label>
          <h3 style={{ fontSize: 16, margin: "16px 0 8px" }}>Pacotes</h3>
          {pacotes.length === 0 && <p style={{ color: "#57534C", margin: 0 }}>Nenhum pacote comprado.</p>}
          {pacotes.map((p, i) => (
            <p key={i} style={{ margin: "4px 0", color: "#4A4640" }}>
              {p.pacote_nome} · {p.creditos_restantes} créditos · válido até {formatDateInput(p.valido_ate)}
            </p>
          ))}
          <div class="acoes">
            <button type="button" class="btn-secondary" onClick={apagar}>Apagar</button>
            <button type="button" class="btn-primary" disabled={salvando} onClick={salvar}>Salvar</button>
          </div>
          <button type="button" class="btn-secondary" style={{ marginTop: 8 }} onClick={() => setAberto(null)}>Fechar</button>
        </div>
      )}
    </Screen>
  );
}
