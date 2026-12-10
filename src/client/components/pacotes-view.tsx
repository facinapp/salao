/** Pacotes de serviços: créditos, preço e validade. */
import { useState } from "preact/hooks";
import { api, mensagemDeErro, type Pacote } from "../api";
import { formatBRL } from "../lib/format";
import { useAsync } from "../lib/use-async";
import { Aviso, Campo, EmptyState, ErrorState, Screen, Skeleton } from "./ui/states";

const NOVO = { nome: "", servicos_inclusos: 4, preco: 0, validade_dias: 30, ativo: 1 };

export function PacotesView() {
  const carga = useAsync(() => api<{ pacotes: Pacote[] }>("GET", "/api/owner/pacotes"), []);
  const [aberto, setAberto] = useState<Pacote | null>(null);
  const [criando, setCriando] = useState(false);
  const [form, setForm] = useState(NOVO);
  const [aviso, setAviso] = useState("");
  const [salvando, setSalvando] = useState(false);

  async function criar() {
    setSalvando(true);
    setAviso("");
    try {
      await api("POST", "/api/owner/pacotes", form);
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
      await api("PUT", `/api/owner/pacotes/${aberto.id}`, aberto);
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
      await api("DELETE", `/api/owner/pacotes/${aberto.id}`);
      setAberto(null);
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    }
  }

  const lista = carga.data?.pacotes ?? [];

  return (
    <Screen titulo="Pacotes" subtitulo="Créditos que a cliente compra para voltar com preço fechado.">
      <button type="button" class="btn-primary" style={{ marginTop: 16 }} onClick={() => { setCriando(true); setAberto(null); }}>
        Novo pacote
      </button>
      {aviso && <Aviso texto={aviso} />}
      {criando && (
        <div class="card" style={{ marginTop: 16 }}>
          <Campo id="pc-nome" rotulo="Nome">
            <input id="pc-nome" class="field" value={form.nome} onInput={(e) => setForm({ ...form, nome: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="pc-creditos" rotulo="Serviços inclusos">
            <input id="pc-creditos" class="field" type="number" value={form.servicos_inclusos} onInput={(e) => setForm({ ...form, servicos_inclusos: Number((e.target as HTMLInputElement).value) })} />
          </Campo>
          <Campo id="pc-preco" rotulo="Preço (R$)">
            <input id="pc-preco" class="field" type="number" value={form.preco} onInput={(e) => setForm({ ...form, preco: Number((e.target as HTMLInputElement).value) })} />
          </Campo>
          <Campo id="pc-dias" rotulo="Validade (dias)">
            <input id="pc-dias" class="field" type="number" value={form.validade_dias} onInput={(e) => setForm({ ...form, validade_dias: Number((e.target as HTMLInputElement).value) })} />
          </Campo>
          <div class="acoes">
            <button type="button" class="btn-secondary" onClick={() => setCriando(false)}>Fechar</button>
            <button type="button" class="btn-primary" disabled={salvando || !form.nome.trim()} onClick={criar}>Cadastrar</button>
          </div>
        </div>
      )}
      {carga.carregando && !carga.data && <Skeleton />}
      {carga.erro && !carga.data && <div style={{ marginTop: 16 }}><ErrorState texto={carga.erro} onRetry={carga.recarregar} /></div>}
      {carga.data && lista.length === 0 && !criando && (
        <div style={{ marginTop: 16 }}>
          <EmptyState
            titulo="Nenhum pacote"
            texto="Um pacote de manicure ou de cortes ajuda a cliente a voltar."
            acao="Criar pacote"
            onAcao={() => setCriando(true)}
          />
        </div>
      )}
      <div class="lista">
        {lista.map((p) => (
          <button key={p.id} type="button" class="item" onClick={() => { setAberto({ ...p }); setCriando(false); }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontWeight: 600 }}>{p.nome}</span>
              <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(p.preco)}</span>
            </div>
            <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
              {p.servicos_inclusos} serviços · {p.validade_dias} dias{p.ativo ? "" : " · pausado"}
            </p>
          </button>
        ))}
      </div>
      {aberto && (
        <div class="card" style={{ marginTop: 16 }}>
          <Campo id="pc-edit-nome" rotulo="Nome">
            <input id="pc-edit-nome" class="field" value={aberto.nome} onInput={(e) => setAberto({ ...aberto, nome: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="pc-edit-preco" rotulo="Preço (R$)">
            <input id="pc-edit-preco" class="field" type="number" value={aberto.preco} onInput={(e) => setAberto({ ...aberto, preco: Number((e.target as HTMLInputElement).value) })} />
          </Campo>
          <Campo id="pc-edit-cred" rotulo="Serviços inclusos">
            <input id="pc-edit-cred" class="field" type="number" value={aberto.servicos_inclusos} onInput={(e) => setAberto({ ...aberto, servicos_inclusos: Number((e.target as HTMLInputElement).value) })} />
          </Campo>
          <Campo id="pc-edit-dias" rotulo="Validade (dias)">
            <input id="pc-edit-dias" class="field" type="number" value={aberto.validade_dias} onInput={(e) => setAberto({ ...aberto, validade_dias: Number((e.target as HTMLInputElement).value) })} />
          </Campo>
          <label style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 16, minHeight: 48 }}>
            <input
              type="checkbox"
              checked={Boolean(aberto.ativo)}
              onChange={(e) => setAberto({ ...aberto, ativo: (e.target as HTMLInputElement).checked ? 1 : 0 })}
              style={{ width: 20, height: 20, accentColor: "#12663D" }}
            />
            <span>Pacote à venda</span>
          </label>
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
