/** Painel do dono — hoje, servicos, clientes e caixa (navegação inferior, 4 abas). */
import { useEffect, useState } from "preact/hooks";
import { api, getToken, setToken, type Agendamento, type Servico, type Profissional, type Cliente, type Produto, type Pacote, type FilaItem } from "./api";
import { LoginView } from "./components/login-view";
import { SettingsView } from "./components/settings-view";
import { MessagesView } from "./components/messages-view";
import { DateInput, parseDateInput, formatDateInput } from "./components/date-input";

function formatBRL(value: number): string {
  return (value ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function hojeISO(): string {
  return new Date().toISOString().slice(0, 10);
}

function statusPill(status: string): { bg: string; color: string; label: string } {
  switch (status) {
    case "agendado": return { bg: "#FBF0D9", color: "#78440A", label: "Agendado" };
    case "confirmado": return { bg: "#E3F1EA", color: "#0D4F2F", label: "Confirmado" };
    case "concluido": return { bg: "#E3F1EA", color: "#0D4F2F", label: "Concluído" };
    case "cancelado": return { bg: "#FBE6E4", color: "#8B1D1D", label: "Cancelado" };
    case "lista_espera": return { bg: "#E7E2D7", color: "#4A4640", label: "Lista de espera" };
    default: return { bg: "#E7E2D7", color: "#4A4640", label: status };
  }
}

type Aba = "hoje" | "servicos" | "clientes" | "caixa" | "mensagens" | "config";

export function App() {
  const [logado, setLogado] = useState(false);
  const [checando, setChecando] = useState(true);
  const [aba, setAba] = useState<Aba>("hoje");

  useEffect(() => {
    const token = getToken();
    if (!token) {
      api<{ hasPin: boolean }>("GET", "/api/owner/status")
        .then((s) => {
          if (!s.hasPin && !s.accessConfigured) setLogado(true);
          setChecando(false);
        })
        .catch(() => setChecando(false));
    } else {
      setLogado(true);
      setChecando(false);
    }
  }, []);

  if (checando) return <p style={{ padding: 20, color: "#57534C" }}>Carregando...</p>;
  if (!logado) return <LoginView onLogin={() => setLogado(true)} />;

  return (
    <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px 20px 96px" }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 0" }}>
        <p style={{ margin: 0, fontWeight: 700, fontSize: 24, color: "#12663D" }}>facin</p>
        <div style={{ display: "flex", gap: 8 }}>
          <button class="btn-secondary" style={{ width: "auto", height: 40, padding: "0 12px" }} onClick={() => setAba("mensagens")}>
            Mensagens
          </button>
          <button class="btn-secondary" style={{ width: "auto", height: 40, padding: "0 12px" }} onClick={() => setAba("config")}>
            Ajustes
          </button>
          <button
            class="btn-secondary"
            style={{ width: "auto", height: 40, padding: "0 12px" }}
            onClick={() => { setToken(null); setLogado(false); }}
          >
            Sair
          </button>
        </div>
      </header>

      {aba === "hoje" && <Hoje />}
      {aba === "servicos" && <ServicosTab />}
      {aba === "clientes" && <ClientesTab />}
      {aba === "caixa" && <CaixaTab />}
      {aba === "mensagens" && <MessagesView />}
      {aba === "config" && <SettingsView />}

      <nav
        style={{
          position: "fixed", left: 0, right: 0, bottom: 0, background: "#FAF8F4",
          borderTop: "1px solid #D4CEC2", display: "flex", zIndex: 10,
        }}
      >
        {(["hoje", "servicos", "clientes", "caixa"] as Aba[]).map((t) => (
          <button
            key={t}
            style={{
              flex: 1, height: 64, border: "none", cursor: "pointer",
              background: "none", color: aba === t ? "#12663D" : "#57534C",
              fontWeight: aba === t ? 700 : 500, fontSize: 14,
            }}
            onClick={() => setAba(t)}
          >
            {t === "hoje" && "Hoje"}
            {t === "servicos" && "Serviços"}
            {t === "clientes" && "Clientes"}
            {t === "caixa" && "Caixa"}
          </button>
        ))}
      </nav>
    </div>
  );
}

function Hoje() {
  const [data, setData] = useState(hojeISO());
  const [resumo, setResumo] = useState<null | {
    total: number; por_status: Record<string, number>; receita: number; proximos: Agendamento[];
  }>(null);
  const [fila, setFila] = useState<FilaItem[]>([]);
  const [retorno, setRetorno] = useState<Array<{
    cliente_id: number; cliente_name: string; cliente_phone: string;
    ultima_visita: string; dias_sem_visita: number; mensagem: string; whatsapp_link: string;
  }>>([]);
  const [erro, setErro] = useState("");
  const [forma, setForma] = useState<Record<number, string>>({});

  async function carregar(d: string) {
    try {
      const r = await api<{ total: number; por_status: Record<string, number>; receita: number; proximos: Agendamento[] }>(
        "GET", `/api/owner/resumo?data=${d}`,
      );
      setResumo(r);
      const f = await api<{ fila: FilaItem[] }>("GET", "/api/lembretes");
      setFila(f.fila);
      const ret = await api<{ lista: typeof retorno }>("GET", "/api/retencao/retorno");
      setRetorno(ret.lista);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  useEffect(() => { carregar(data); }, [data]);

  async function mudarStatus(id: number, status: string) {
    try {
      const body: Record<string, unknown> = { status };
      if (status === "concluido") {
        const f = forma[id];
        if (!f) { setErro("Escolha a forma de pagamento para concluir."); return; }
        body.forma_pagamento = f;
      }
      await api("PATCH", `/api/owner/agendamentos/${id}/status`, body);
      await carregar(data);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function marcarEnviado(id: number) {
    try {
      await api("POST", `/api/lembretes/${id}/enviado`);
      await carregar(data);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "8px 0 4px" }}>Dia organizado</h1>
      <div style={{ marginBottom: 16 }}>
        <DateInput
          value={formatDateInput(data)}
          onChange={(v) => {
            const iso = parseDateInput(v);
            if (iso) { setData(iso); }
          }}
        />
      </div>
      {erro && <p style={{ color: "#8B1D1D", background: "#FBE6E4", border: "1px solid #C8524B", borderRadius: 12, padding: 12 }}>{erro}</p>}
      {resumo && (
        <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
          <div class="card" style={{ flex: 1, textAlign: "center" }}>
            <p class="font-mono" style={{ margin: 0, fontSize: 24, fontWeight: 700 }}>{resumo.total}</p>
            <p style={{ margin: 0, color: "#57534C", fontSize: 13 }}>servicos no dia</p>
          </div>
          <div class="card" style={{ flex: 1, textAlign: "center" }}>
            <p class="font-mono" style={{ margin: 0, fontSize: 24, fontWeight: 700 }}>{formatBRL(resumo.receita)}</p>
            <p style={{ margin: 0, color: "#57534C", fontSize: 13 }}>receita do dia</p>
          </div>
        </div>
      )}

      <h2 style={{ fontSize: 18, margin: "20px 0 12px" }}>Proximos servicos</h2>
      {resumo?.proximos.length === 0 && <p style={{ color: "#57534C" }}>Nada agendado neste dia.</p>}
      {resumo?.proximos.map((b) => {
        const pill = statusPill(b.status);
        return (
          <div key={b.id} class="card" style={{ marginBottom: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <p style={{ margin: 0, fontWeight: 600 }}>{b.cliente_name}</p>
              <span class="pill" style={{ background: pill.bg, color: pill.color }}>{pill.label}</span>
            </div>
            <p style={{ margin: "6px 0 0", color: "#4A4640", fontSize: 14 }}>
              {b.servico_name} com {b.profissional_name}
            </p>
            <p class="font-mono" style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
              {b.start_time} as {b.end_time} · {formatBRL(b.total)}
              {b.credito_origem !== "avulso" ? ` · ${b.credito_origem}` : ""}
            </p>
            <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 13 }}>Codigo {b.identifier}</p>
            {b.sinal_status === "pendente" && (
              <p style={{ margin: "8px 0 0", color: "#78440A", background: "#FBF0D9", borderRadius: 8, padding: "8px 10px", fontSize: 14 }}>
                Sinal de {formatBRL(b.sinal_valor)} aguardando confirmacao.
                <button
                  style={{ background: "none", border: "none", color: "#78440A", fontWeight: 700, marginLeft: 8, cursor: "pointer" }}
                  onClick={async () => {
                    await api("POST", `/api/owner/agendamentos/${b.id}/sinal-confirmado`);
                    await carregar(data);
                  }}
                >
                  Confirmar recebimento
                </button>
              </p>
            )}
            <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
              {b.status === "agendado" && (
                <button class="btn-secondary" style={{ height: 44, flex: 1 }} onClick={() => mudarStatus(b.id, "confirmado")}>
                  Confirmar
                </button>
              )}
              {b.status === "confirmado" && (
                <>
                  <select
                    class="field"
                    style={{ height: 44, flex: 1 }}
                    value={forma[b.id] ?? ""}
                    onChange={(e) => setForma({ ...forma, [b.id]: (e.target as HTMLSelectElement).value })}
                  >
                    <option value="">Pagamento...</option>
                    <option value="pix">Pix</option>
                    <option value="dinheiro">Dinheiro</option>
                    <option value="cartao">Cartao</option>
                  </select>
                  <button class="btn-primary" style={{ height: 44, flex: 1 }} onClick={() => mudarStatus(b.id, "concluido")}>
                    Concluir
                  </button>
                </>
              )}
              {(b.status === "agendado" || b.status === "confirmado") && (
                <button class="btn-secondary" style={{ height: 44, flex: 1 }} onClick={() => mudarStatus(b.id, "cancelado")}>
                  Cancelar
                </button>
              )}
            </div>
          </div>
        );
      })}

      <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Confirmar hoje</h2>
      {fila.filter((f) => f.tipo === "confirmacao" && f.status === "pendente").length === 0 && (
        <p style={{ color: "#57534C" }}>Nada para confirmar agora.</p>
      )}
      {fila.filter((f) => f.tipo === "confirmacao" && f.status === "pendente").map((f) => (
        <div key={f.id} class="card" style={{ marginBottom: 12 }}>
          <p style={{ margin: 0, fontWeight: 600 }}>{f.cliente_name} — {f.identifier}</p>
          <p style={{ margin: "6px 0", color: "#4A4640", fontSize: 14 }}>{f.mensagem}</p>
          <div style={{ display: "flex", gap: 8 }}>
            <a href={f.whatsapp_link} target="_blank" rel="noreferrer" class="btn-primary" style={{ textDecoration: "none", height: 44, flex: 1 }}>
              Enviar no WhatsApp
            </a>
            <button class="btn-secondary" style={{ height: 44, flex: 1 }} onClick={() => marcarEnviado(f.id)}>
              Marcar enviado
            </button>
          </div>
        </div>
      ))}

      <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Lembretes para enviar</h2>
      {fila.filter((f) => f.tipo === "lembrete" && f.status === "pendente").length === 0 && (
        <p style={{ color: "#57534C" }}>Nenhum lembrete pendente.</p>
      )}
      {fila.filter((f) => f.tipo === "lembrete" && f.status === "pendente").map((f) => (
        <div key={f.id} class="card" style={{ marginBottom: 12 }}>
          <p style={{ margin: 0, fontWeight: 600 }}>{f.cliente_name} — {f.identifier}</p>
          <p style={{ margin: "6px 0", color: "#4A4640", fontSize: 14 }}>{f.mensagem}</p>
          <div style={{ display: "flex", gap: 8 }}>
            <a href={f.whatsapp_link} target="_blank" rel="noreferrer" class="btn-primary" style={{ textDecoration: "none", height: 44, flex: 1 }}>
              Enviar no WhatsApp
            </a>
            <button class="btn-secondary" style={{ height: 44, flex: 1 }} onClick={() => marcarEnviado(f.id)}>
              Marcar enviado
            </button>
          </div>
        </div>
      ))}

      <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Hora de voltar</h2>
      {retorno.length === 0 && <p style={{ color: "#57534C" }}>Ninguem sumido por aqui.</p>}
      {retorno.map((r) => (
        <div key={r.cliente_id} class="card" style={{ marginBottom: 12 }}>
          <p style={{ margin: 0, fontWeight: 600 }}>{r.cliente_name}</p>
          <p style={{ margin: "4px 0", color: "#4A4640", fontSize: 14 }}>
            Ultima visita {formatDateInput(r.ultima_visita)} · {r.dias_sem_visita} dias sem aparecer
          </p>
          <p style={{ margin: "4px 0", color: "#4A4640", fontSize: 14 }}>{r.mensagem}</p>
          <a href={r.whatsapp_link} target="_blank" rel="noreferrer" class="btn-primary" style={{ textDecoration: "none", height: 44 }}>
            Chamar no WhatsApp
          </a>
        </div>
      ))}
    </div>
  );
}

function ServicosTab() {
  const [servicos, setServicos] = useState<Servico[]>([]);
  const [profissionais, setProfissionais] = useState<Profissional[]>([]);
  const [produtos, setProdutos] = useState<Produto[]>([]);
  const [pacotes, setPacotes] = useState<Pacote[]>([]);
  const [erro, setErro] = useState("");
  const [novaServico, setNovaServico] = useState({ name: "", description: "", duration: 60, price: 80, capacidade: 1 });

  async function carregar() {
    try {
      const a = await api<{ servicos: Servico[] }>("GET", "/api/owner/servicos");
      setServicos(a.servicos);
      const p = await api<{ profissionais: Profissional[] }>("GET", "/api/owner/profissionais");
      setProfissionais(p.profissionais);
      const pr = await api<{ produtos: Produto[] }>("GET", "/api/owner/produtos");
      setProdutos(pr.produtos);
      const pc = await api<{ pacotes: Pacote[] }>("GET", "/api/owner/pacotes");
      setPacotes(pc.pacotes);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  useEffect(() => { carregar(); }, []);

  async function criarServico() {
    setErro("");
    try {
      await api("POST", "/api/owner/servicos", { ...novaServico, color: "#12663D", category: "serviço" });
      setNovaServico({ name: "", description: "", duration: 60, price: 80, capacidade: 1 });
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "8px 0 4px" }}>Serviços e profissionais</h1>
      {erro && <p style={{ color: "#8B1D1D" }}>{erro}</p>}

      <h2 style={{ fontSize: 18, margin: "20px 0 12px" }}>Serviços</h2>
      {servicos.map((a) => (
        <div key={a.id} class="card" style={{ marginBottom: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>{a.name}</p>
            <p class="font-mono" style={{ margin: 0, fontWeight: 700 }}>{formatBRL(a.price)}</p>
          </div>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
            {a.duration} min
          </p>
        </div>
      ))}
      <div class="card" style={{ marginTop: 8 }}>
        <p style={{ margin: "0 0 12px", fontWeight: 600 }}>Novo servico</p>
        <label class="label">Nome</label>
        <input class="field" value={novaServico.name} onInput={(e) => setNovaServico({ ...novaServico, name: (e.target as HTMLInputElement).value })} />
        <div style={{ marginTop: 12 }}>
          <label class="label">Descricao</label>
          <input class="field" value={novaServico.description} onInput={(e) => setNovaServico({ ...novaServico, description: (e.target as HTMLInputElement).value })} />
        </div>
        <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
          <div style={{ flex: 1 }}>
            <label class="label">Duracao (min)</label>
            <input class="field" type="number" value={novaServico.duration} onInput={(e) => setNovaServico({ ...novaServico, duration: Number((e.target as HTMLInputElement).value) })} />
          </div>
          <div style={{ flex: 1 }}>
            <label class="label">Preco (R$)</label>
            <input class="field" type="number" value={novaServico.price} onInput={(e) => setNovaServico({ ...novaServico, price: Number((e.target as HTMLInputElement).value) })} />
          </div>
          <div style={{ flex: 1 }}>
            <label class="label">Vagas</label>
            <input class="field" type="number" value={novaServico.capacidade} onInput={(e) => setNovaServico({ ...novaServico, capacidade: Number((e.target as HTMLInputElement).value) })} />
          </div>
        </div>
        <button class="btn-primary" style={{ marginTop: 16 }} disabled={!novaServico.name} onClick={criarServico}>
          Criar servico
        </button>
      </div>

      <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Profissionais</h2>
      {profissionais.map((p) => (
        <div key={p.id} class="card" style={{ marginBottom: 12 }}>
          <p style={{ margin: 0, fontWeight: 600 }}>{p.name}</p>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
            {p.title}{p.comissao_percent ? ` · comissão ${p.comissao_percent}%` : ""}
          </p>
        </div>
      ))}

      <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Produtos</h2>
      {produtos.map((p) => (
        <div key={p.id} class="card" style={{ marginBottom: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>{p.name}</p>
            <p class="font-mono" style={{ margin: 0, fontWeight: 700 }}>{formatBRL(p.price)}</p>
          </div>
          <p style={{ margin: "4px 0 0", color: p.stock <= 3 ? "#8B1D1D" : "#57534C", fontSize: 14 }}>
            Estoque: {p.stock} {p.stock <= 3 ? "· estoque baixo" : ""}
          </p>
        </div>
      ))}

      <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Pacotes de servicos</h2>
      {pacotes.map((p) => (
        <div key={p.id} class="card" style={{ marginBottom: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>{p.nome}</p>
            <p class="font-mono" style={{ margin: 0, fontWeight: 700 }}>{formatBRL(p.preco)}</p>
          </div>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
            {p.servicos_inclusos} serviços · válido por {p.validade_dias} dias
          </p>
        </div>
      ))}
    </div>
  );
}

function ClientesTab() {
  const [clientes, setClientes] = useState<Cliente[]>([]);
  const [selecionado, setSelecionado] = useState<Cliente | null>(null);
  const [pacotesCliente, setPacotesCliente] = useState<Array<{ pacote_nome: string; creditos_restantes: number; valido_ate: string }>>([]);
  const [assinatura, setAssinatura] = useState<null | { servicos_mes: number; preco_mensal: number; inicio: string }>(null);
  const [erro, setErro] = useState("");

  async function carregar() {
    try {
      const d = await api<{ clientes: Cliente[] }>("GET", "/api/owner/clientes");
      setClientes(d.clientes);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  useEffect(() => { carregar(); }, []);

  async function abrirCliente(a: Cliente) {
    setSelecionado(a);
    try {
      const p = await api<{ pacotes: typeof pacotesCliente }>("GET", `/api/owner/clientes/${a.id}/pacotes`);
      setPacotesCliente(p.pacotes);
      const s = await api<{ assinatura: typeof assinatura }>("GET", `/api/owner/clientes/${a.id}/assinatura`);
      setAssinatura(s.assinatura);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "8px 0 4px" }}>Clientes</h1>
      <p style={{ color: "#57534C", margin: "0 0 16px" }}>Cliente voltando e o que mantem o salao cheio.</p>
      {erro && <p style={{ color: "#8B1D1D" }}>{erro}</p>}
      {clientes.map((a) => (
        <button
          key={a.id}
          class="card"
          style={{ display: "block", width: "100%", textAlign: "left", marginBottom: 12, cursor: "pointer" }}
          onClick={() => abrirCliente(a)}
        >
          <p style={{ margin: 0, fontWeight: 600 }}>{a.name}</p>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{a.phone}</p>
          {a.assinante === 1 && <span class="pill" style={{ background: "#E3F1EA", color: "#0D4F2F", marginTop: 8 }}>Assinante</span>}
        </button>
      ))}

      {selecionado && (
        <div class="card" style={{ marginTop: 16 }}>
          <p style={{ margin: 0, fontWeight: 700, fontSize: 18 }}>{selecionado.name}</p>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{selecionado.phone}</p>
          <h3 style={{ fontSize: 16, margin: "16px 0 8px" }}>Pacotes</h3>
          {pacotesCliente.length === 0 && <p style={{ color: "#57534C", fontSize: 14 }}>Nenhum pacote comprado.</p>}
          {pacotesCliente.map((p, i) => (
            <p key={i} style={{ margin: "4px 0", color: "#4A4640", fontSize: 14 }}>
              {p.pacote_nome} · {p.creditos_restantes} creditos · valido ate {formatDateInput(p.valido_ate)}
            </p>
          ))}
          <h3 style={{ fontSize: 16, margin: "16px 0 8px" }}>Assinatura</h3>
          {assinatura ? (
            <p style={{ margin: "4px 0", color: "#4A4640", fontSize: 14 }}>
              {assinatura.servicos_mes === 0 ? "Ilimitada" : `${assinatura.servicos_mes} servicos/mês`} · {formatBRL(assinatura.preco_mensal)}/mes · desde {formatDateInput(assinatura.inicio)}
            </p>
          ) : (
            <p style={{ color: "#57534C", fontSize: 14 }}>Sem assinatura ativa.</p>
          )}
          <button
            style={{ background: "none", border: "none", color: "#12663D", fontWeight: 600, padding: "12px 0 0", cursor: "pointer" }}
            onClick={() => setSelecionado(null)}
          >
            Fechar
          </button>
        </div>
      )}
    </div>
  );
}

function CaixaTab() {
  const [data, setData] = useState(hojeISO());
  const [caixa, setCaixa] = useState<null | {
    total: number; por_forma: Record<string, number>;
    comissao_por_profissional: Array<{ profissional_id: number; profissional_name: string; comissao: number; atendimentos: number }>;
    servicos: number; produtos: number; sinais: number;
  }>(null);
  const [erro, setErro] = useState("");

  async function carregar(d: string) {
    try {
      const c = await api<typeof caixa>("GET", `/api/owner/caixa?data=${d}`);
      setCaixa(c);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  useEffect(() => { carregar(data); }, [data]);

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "8px 0 4px" }}>Caixa fechado</h1>
      <div style={{ marginBottom: 16 }}>
        <DateInput
          value={formatDateInput(data)}
          onChange={(v) => {
            const iso = parseDateInput(v);
            if (iso) setData(iso);
          }}
        />
      </div>
      {erro && <p style={{ color: "#8B1D1D" }}>{erro}</p>}
      {caixa && (
        <div>
          <div class="card" style={{ textAlign: "center", marginBottom: 12 }}>
            <p class="font-mono" style={{ margin: 0, fontSize: 32, fontWeight: 700 }}>{formatBRL(caixa.total)}</p>
            <p style={{ margin: 0, color: "#57534C", fontSize: 14 }}>
              {caixa.servicos} atendimentos · {caixa.produtos} produtos vendidos
            </p>
          </div>
          <h2 style={{ fontSize: 18, margin: "20px 0 12px" }}>Por forma de pagamento</h2>
          {Object.entries(caixa.por_forma).map(([forma, valor]) => (
            <div key={forma} class="card" style={{ marginBottom: 8, display: "flex", justifyContent: "space-between" }}>
              <span style={{ textTransform: "capitalize" }}>{forma}</span>
              <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(valor)}</span>
            </div>
          ))}
          {caixa.sinais > 0 && (
            <div class="card" style={{ marginBottom: 8, display: "flex", justifyContent: "space-between" }}>
              <span>Sinais confirmados</span>
              <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(caixa.sinais)}</span>
            </div>
          )}
          <h2 style={{ fontSize: 18, margin: "20px 0 12px" }}>Comissao por profissional</h2>
          {caixa.comissao_por_profissional.length === 0 && <p style={{ color: "#57534C" }}>Nenhuma comissao neste dia.</p>}
          {caixa.comissao_por_profissional.map((c) => (
            <div key={c.profissional_id} class="card" style={{ marginBottom: 8, display: "flex", justifyContent: "space-between" }}>
              <span>{c.profissional_name} · {c.atendimentos} {c.atendimentos === 1 ? "serviço" : "servicos"}</span>
              <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(c.comissao)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
