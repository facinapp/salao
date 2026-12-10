/** Quem atende: lista, ficha, folga da semana e cadastro. */
import { useState } from "preact/hooks";
import { api, mensagemDeErro, type Profissional } from "../api";
import { useAsync } from "../lib/use-async";
import { Aviso, Campo, EmptyState, ErrorState, Screen, Skeleton } from "./ui/states";

interface Folga { id: number; profissional_id: number; dia_semana: number }
interface Carga { profissionais: Profissional[]; folgas: Folga[] }

const DIAS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const NOVO = { name: "", title: "", email: "", comissao_percent: 30 };

export function ProfissionaisView() {
  const carga = useAsync(async (): Promise<Carga> => {
    const [p, f] = await Promise.all([
      api<{ profissionais: Profissional[] }>("GET", "/api/owner/profissionais"),
      api<{ folgas: Folga[] }>("GET", "/api/settings/folgas"),
    ]);
    return { profissionais: p.profissionais, folgas: f.folgas };
  }, []);
  const [aberto, setAberto] = useState<Profissional | null>(null);
  const [criando, setCriando] = useState(false);
  const [form, setForm] = useState(NOVO);
  const [aviso, setAviso] = useState("");
  const [salvando, setSalvando] = useState(false);

  async function criar() {
    setSalvando(true);
    setAviso("");
    try {
      await api("POST", "/api/owner/profissionais", { ...form, color: "#12663D" });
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
      await api("PUT", `/api/owner/profissionais/${aberto.id}`, aberto);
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
      await api("DELETE", `/api/owner/profissionais/${aberto.id}`);
      setAberto(null);
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    }
  }

  async function alternarFolga(dia: number) {
    if (!aberto || !carga.data) return;
    const atual = carga.data.folgas.find((f) => f.profissional_id === aberto.id && f.dia_semana === dia);
    setAviso("");
    try {
      if (atual) await api("DELETE", `/api/settings/folgas/${atual.id}`);
      else await api("POST", "/api/settings/folgas", { profissional_id: aberto.id, dia_semana: dia });
      carga.recarregar();
    } catch (e) {
      setAviso(mensagemDeErro(e));
    }
  }

  const lista = carga.data?.profissionais ?? [];

  return (
    <Screen titulo="Profissionais" subtitulo="Quem atende, a comissão e o dia de folga.">
      <button type="button" class="btn-primary" style={{ marginTop: 16 }} onClick={() => { setCriando(true); setAberto(null); }}>
        Nova profissional
      </button>
      {aviso && <Aviso texto={aviso} />}
      {criando && (
        <div class="card" style={{ marginTop: 16 }}>
          <Campo id="pf-nome" rotulo="Nome">
            <input id="pf-nome" class="field" value={form.name} onInput={(e) => setForm({ ...form, name: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="pf-titulo" rotulo="O que faz">
            <input id="pf-titulo" class="field" placeholder="Cabelo, unhas, estética" value={form.title} onInput={(e) => setForm({ ...form, title: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="pf-comissao" rotulo="Comissão (%)">
            <input id="pf-comissao" class="field" type="number" value={form.comissao_percent} onInput={(e) => setForm({ ...form, comissao_percent: Number((e.target as HTMLInputElement).value) })} />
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
            titulo="Ninguém na cadeira ainda"
            texto="Cadastre quem atende para a agenda ter horário de verdade."
            acao="Cadastrar profissional"
            onAcao={() => setCriando(true)}
          />
        </div>
      )}
      <div class="lista">
        {lista.map((p) => (
          <button key={p.id} type="button" class="item" onClick={() => { setAberto({ ...p }); setCriando(false); }}>
            <p style={{ margin: 0, fontWeight: 600 }}>{p.name}</p>
            <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
              {p.title || "Sem especialidade"}{p.comissao_percent ? ` · comissão ${p.comissao_percent}%` : ""}
            </p>
          </button>
        ))}
      </div>
      {aberto && (
        <div class="card" style={{ marginTop: 16 }}>
          <Campo id="pf-edit-nome" rotulo="Nome">
            <input id="pf-edit-nome" class="field" value={aberto.name} onInput={(e) => setAberto({ ...aberto, name: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="pf-edit-titulo" rotulo="O que faz">
            <input id="pf-edit-titulo" class="field" value={aberto.title ?? ""} onInput={(e) => setAberto({ ...aberto, title: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="pf-edit-comissao" rotulo="Comissão (%)">
            <input id="pf-edit-comissao" class="field" type="number" value={aberto.comissao_percent ?? 0} onInput={(e) => setAberto({ ...aberto, comissao_percent: Number((e.target as HTMLInputElement).value) })} />
          </Campo>
          <p class="label" style={{ marginTop: 16 }}>Folga fixa</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {DIAS.map((dia, i) => {
              const marcada = (carga.data?.folgas ?? []).some((f) => f.profissional_id === aberto.id && f.dia_semana === i);
              return (
                <button
                  key={dia}
                  type="button"
                  class="btn-secondary"
                  style={{ width: "auto", padding: "0 12px", background: marcada ? "#FBF0D9" : undefined, borderColor: marcada ? "#D6A146" : undefined }}
                  onClick={() => alternarFolga(i)}
                >
                  {dia}
                </button>
              );
            })}
          </div>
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
