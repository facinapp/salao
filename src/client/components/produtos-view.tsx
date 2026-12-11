/** Produtos da prateleira: lista, estoque e cadastro. */
import { useState } from "preact/hooks";
import { api, mensagemDeErro, type Produto } from "../api";
import { formatBRL } from "../lib/format";
import { useAsync } from "../lib/use-async";
import { usePlano } from "./plano-banner";
import { Aviso, Campo, EmptyState, ErrorState, Screen, Skeleton } from "./ui/states";

const NOVO = { name: "", brand: "", category: "", price: 0, cost: 0, stock: 0 };

export function ProdutosView() {
  const carga = useAsync(() => api<{ produtos: Produto[] }>("GET", "/api/owner/produtos"), []);
  const plano = usePlano();
  const pago = plano.data?.plano === "pago";
  const [aberto, setAberto] = useState<Produto | null>(null);
  const [criando, setCriando] = useState(false);
  const [form, setForm] = useState(NOVO);
  const [aviso, setAviso] = useState("");
  const [salvando, setSalvando] = useState(false);

  async function criar() {
    setSalvando(true);
    setAviso("");
    try {
      await api("POST", "/api/owner/produtos", form);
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
      await api("PUT", `/api/owner/produtos/${aberto.id}`, aberto);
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
      await api("DELETE", `/api/owner/produtos/${aberto.id}`);
      setAberto(null);
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    }
  }

  const lista = carga.data?.produtos ?? [];

  return (
    <Screen titulo="Produtos" subtitulo="O que sai da prateleira junto com o atendimento.">
      {plano.data && !pago && (
        <article class="aviso-plano" style={{ marginTop: 16 }}>
          <p style={{ margin: 0 }}>A venda no balcão e o estoque fazem parte do plano pago. A lista do que já existe continua aqui.</p>
        </article>
      )}
      {pago && (
        <button type="button" class="btn-primary" style={{ marginTop: 16 }} onClick={() => { setCriando(true); setAberto(null); }}>
          Novo produto
        </button>
      )}
      {aviso && <Aviso texto={aviso} />}
      {criando && (
        <div class="card" style={{ marginTop: 16 }}>
          <Campo id="pr-nome" rotulo="Nome">
            <input id="pr-nome" class="field" value={form.name} onInput={(e) => setForm({ ...form, name: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="pr-marca" rotulo="Marca">
            <input id="pr-marca" class="field" value={form.brand} onInput={(e) => setForm({ ...form, brand: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="pr-preco" rotulo="Preço (R$)">
            <input id="pr-preco" class="field" type="number" value={form.price} onInput={(e) => setForm({ ...form, price: Number((e.target as HTMLInputElement).value) })} />
          </Campo>
          <Campo id="pr-estoque" rotulo="Estoque">
            <input id="pr-estoque" class="field" type="number" value={form.stock} onInput={(e) => setForm({ ...form, stock: Number((e.target as HTMLInputElement).value) })} />
          </Campo>
          <div class="acoes">
            <button type="button" class="btn-secondary" onClick={() => setCriando(false)}>Fechar</button>
            <button type="button" class="btn-primary" disabled={salvando || !form.name.trim()} onClick={criar}>Cadastrar</button>
          </div>
        </div>
      )}
      {carga.carregando && !carga.data && <Skeleton />}
      {carga.erro && !carga.data && <div style={{ marginTop: 16 }}><ErrorState texto={carga.erro} onRetry={carga.recarregar} /></div>}
      {carga.data && lista.length === 0 && !criando && (
        <div style={{ marginTop: 16 }}>
          <EmptyState
            titulo="Prateleira vazia"
            texto="Cadastre shampoo, esmalte ou o que a cliente leva para casa."
            acao={pago ? "Cadastrar produto" : undefined}
            onAcao={pago ? () => setCriando(true) : undefined}
          />
        </div>
      )}
      <div class="lista">
        {lista.map((p) => (
          <button key={p.id} type="button" class="item" onClick={() => { setAberto({ ...p }); setCriando(false); }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontWeight: 600 }}>{p.name}</span>
              <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(p.price)}</span>
            </div>
            <p style={{ margin: "4px 0 0", color: pago && p.stock <= 3 ? "#8B1D1D" : "#57534C", fontSize: 14 }}>
              Estoque: {p.stock}{pago && p.stock <= 3 ? " · acabando" : ""}
            </p>
          </button>
        ))}
      </div>
      {aberto && (
        <div class="card" style={{ marginTop: 16 }}>
          <Campo id="pr-edit-nome" rotulo="Nome">
            <input id="pr-edit-nome" class="field" value={aberto.name} onInput={(e) => setAberto({ ...aberto, name: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="pr-edit-preco" rotulo="Preço (R$)">
            <input id="pr-edit-preco" class="field" type="number" value={aberto.price} onInput={(e) => setAberto({ ...aberto, price: Number((e.target as HTMLInputElement).value) })} />
          </Campo>
          <Campo id="pr-edit-estoque" rotulo="Estoque">
            <input id="pr-edit-estoque" class="field" type="number" value={aberto.stock} onInput={(e) => setAberto({ ...aberto, stock: Number((e.target as HTMLInputElement).value) })} />
          </Campo>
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
