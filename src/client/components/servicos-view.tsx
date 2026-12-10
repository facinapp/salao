/** Serviços do salão: lista, ficha e cadastro. */
import { useState } from "preact/hooks";
import { api, mensagemDeErro, type Servico } from "../api";
import { formatBRL } from "../lib/format";
import { useAsync } from "../lib/use-async";
import { Aviso, Campo, EmptyState, ErrorState, Screen, Skeleton } from "./ui/states";

const NOVO = { name: "", description: "", duration: 60, price: 80, capacidade: 1 };

export function ServicosView() {
  const carga = useAsync(() => api<{ servicos: Servico[] }>("GET", "/api/owner/servicos"), []);
  const [aberto, setAberto] = useState<Servico | null>(null);
  const [criando, setCriando] = useState(false);
  const [form, setForm] = useState(NOVO);
  const [aviso, setAviso] = useState("");
  const [salvando, setSalvando] = useState(false);

  async function criar() {
    setSalvando(true);
    setAviso("");
    try {
      await api("POST", "/api/owner/servicos", { ...form, color: "#12663D", category: "serviço" });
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
      await api("PUT", `/api/owner/servicos/${aberto.id}`, aberto);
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
    setAviso("");
    try {
      await api("DELETE", `/api/owner/servicos/${aberto.id}`);
      setAberto(null);
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    }
  }

  const lista = carga.data?.servicos ?? [];

  return (
    <Screen titulo="Serviços" subtitulo="O que o salão faz, por quanto tempo e por qual valor.">
      <button type="button" class="btn-primary" style={{ marginTop: 16 }} onClick={() => { setCriando(true); setAberto(null); }}>
        Novo serviço
      </button>
      {aviso && <Aviso texto={aviso} />}
      {criando && (
        <div class="card" style={{ marginTop: 16 }}>
          <Campo id="sv-nome" rotulo="Nome">
            <input id="sv-nome" class="field" value={form.name} onInput={(e) => setForm({ ...form, name: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="sv-desc" rotulo="Descrição">
            <input id="sv-desc" class="field" value={form.description} onInput={(e) => setForm({ ...form, description: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="sv-dur" rotulo="Duração (minutos)">
            <input id="sv-dur" class="field" inputMode="numeric" type="number" value={form.duration} onInput={(e) => setForm({ ...form, duration: Number((e.target as HTMLInputElement).value) })} />
          </Campo>
          <Campo id="sv-preco" rotulo="Preço (R$)">
            <input id="sv-preco" class="field" inputMode="decimal" type="number" value={form.price} onInput={(e) => setForm({ ...form, price: Number((e.target as HTMLInputElement).value) })} />
          </Campo>
          <Campo id="sv-vagas" rotulo="Vagas no mesmo horário">
            <input id="sv-vagas" class="field" inputMode="numeric" type="number" value={form.capacidade} onInput={(e) => setForm({ ...form, capacidade: Number((e.target as HTMLInputElement).value) })} />
          </Campo>
          <div class="acoes">
            <button type="button" class="btn-secondary" onClick={() => setCriando(false)}>Fechar</button>
            <button type="button" class="btn-primary" disabled={salvando || !form.name.trim()} onClick={criar}>
              {salvando ? "Salvando..." : "Cadastrar serviço"}
            </button>
          </div>
        </div>
      )}
      {carga.carregando && !carga.data && <Skeleton />}
      {carga.erro && !carga.data && <div style={{ marginTop: 16 }}><ErrorState texto={carga.erro} onRetry={carga.recarregar} /></div>}
      {carga.data && lista.length === 0 && !criando && (
        <div style={{ marginTop: 16 }}>
          <EmptyState
            titulo="Nenhum serviço ainda"
            texto="Cadastre o primeiro para a cliente conseguir agendar."
            acao="Cadastrar serviço"
            onAcao={() => setCriando(true)}
          />
        </div>
      )}
      <div class="lista">
        {lista.map((s) => (
          <button key={s.id} type="button" class="item" onClick={() => { setAberto({ ...s }); setCriando(false); }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontWeight: 600 }}>{s.name}</span>
              <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(s.price)}</span>
            </div>
            <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{s.duration} min</p>
          </button>
        ))}
      </div>
      {aberto && (
        <div class="card" style={{ marginTop: 16 }}>
          <Campo id="sv-edit-nome" rotulo="Nome">
            <input id="sv-edit-nome" class="field" value={aberto.name} onInput={(e) => setAberto({ ...aberto, name: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="sv-edit-desc" rotulo="Descrição">
            <input id="sv-edit-desc" class="field" value={aberto.description ?? ""} onInput={(e) => setAberto({ ...aberto, description: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="sv-edit-dur" rotulo="Duração (minutos)">
            <input id="sv-edit-dur" class="field" type="number" value={aberto.duration} onInput={(e) => setAberto({ ...aberto, duration: Number((e.target as HTMLInputElement).value) })} />
          </Campo>
          <Campo id="sv-edit-preco" rotulo="Preço (R$)">
            <input id="sv-edit-preco" class="field" type="number" value={aberto.price} onInput={(e) => setAberto({ ...aberto, price: Number((e.target as HTMLInputElement).value) })} />
          </Campo>
          <div class="acoes">
            <button type="button" class="btn-secondary" onClick={apagar}>Apagar</button>
            <button type="button" class="btn-primary" disabled={salvando} onClick={salvar}>{salvando ? "Salvando..." : "Salvar"}</button>
          </div>
          <button type="button" class="btn-secondary" style={{ marginTop: 8 }} onClick={() => setAberto(null)}>Fechar</button>
        </div>
      )}
    </Screen>
  );
}
