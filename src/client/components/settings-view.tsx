/** Ajustes do salão: nome, endereço, horários, lembretes e sinal. */
import { useState } from "preact/hooks";
import { api, getTenant, mensagemDeErro, setToken } from "../api";
import { useAsync } from "../lib/use-async";
import { Aviso, Campo, ErrorState, Screen, Skeleton } from "./ui/states";

interface DiaHorario {
  aberto: boolean;
  inicio: string;
  fim: string;
}

interface Settings {
  nome: string;
  whatsapp: string;
  endereco: string;
  antecedencia_minima_min: number;
  intervalo_min: number;
  horarios: Record<string, DiaHorario>;
  lembrete_janelas: number[];
  retorno_dias: number;
  sinal_tipo: string;
  sinal_valor: number;
  pix_chave: string;
  pix_nome: string;
  pix_cidade: string;
  dias_semana: string[];
}

const DIAS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

export function SettingsView() {
  const carga = useAsync(() => api<Settings>("GET", "/api/settings"), []);
  const [rascunho, setRascunho] = useState<Settings | null>(null);
  const settings = rascunho ?? carga.data;
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [salvando, setSalvando] = useState(false);

  function atualizar(next: Settings) {
    setRascunho(next);
    setOk("");
  }

  async function salvar() {
    if (!settings) return;
    setErro("");
    setOk("");
    setSalvando(true);
    try {
      const salvo = await api<{ settings: Settings }>("PUT", "/api/settings", settings);
      setRascunho(salvo.settings ? { ...settings, ...salvo.settings } : settings);
      setOk("Ajustes salvos.");
      carga.recarregar();
    } catch (e) {
      setErro(mensagemDeErro(e));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Screen titulo="Ajustes" subtitulo="O nome do salão, o endereço e a hora em que a porta abre.">
      {carga.carregando && !settings && <Skeleton linhas={4} />}
      {carga.erro && !settings && <div style={{ marginTop: 16 }}><ErrorState texto={carga.erro} onRetry={carga.recarregar} /></div>}
      {erro && <Aviso texto={erro} />}
      {ok && <Aviso texto={ok} tom="ok" />}
      {settings && (
        <div style={{ marginTop: 8 }}>
          <h2 style={{ fontSize: 18, margin: "12px 0" }}>O salão</h2>
          <Campo id="cfg-nome" rotulo="Nome do salão">
            <input id="cfg-nome" class="field" value={settings.nome} onInput={(e) => atualizar({ ...settings, nome: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="cfg-wa" rotulo="Telefone / WhatsApp">
            <input id="cfg-wa" class="field" inputMode="tel" placeholder="(00) 00000-0000" value={settings.whatsapp} onInput={(e) => atualizar({ ...settings, whatsapp: (e.target as HTMLInputElement).value })} />
          </Campo>
          <Campo id="cfg-end" rotulo="Endereço">
            <input id="cfg-end" class="field" placeholder="Rua, número, bairro" value={settings.endereco} onInput={(e) => atualizar({ ...settings, endereco: (e.target as HTMLInputElement).value })} />
          </Campo>

          <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Horários</h2>
          {DIAS.map((dia, i) => {
            const h = settings.horarios[String(i)] ?? { aberto: false, inicio: "07:00", fim: "21:00" };
            return (
              <div key={i} class="card" style={{ marginBottom: 8, display: "flex", alignItems: "center", gap: 10, minHeight: 48 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, cursor: "pointer", minHeight: 48 }}>
                  <input
                    type="checkbox"
                    checked={h.aberto}
                    onChange={(e) => atualizar({
                      ...settings,
                      horarios: { ...settings.horarios, [String(i)]: { ...h, aberto: (e.target as HTMLInputElement).checked } },
                    })}
                    style={{ width: 20, height: 20, accentColor: "#12663D" }}
                  />
                  <span style={{ fontWeight: 600 }}>{dia}</span>
                </label>
                {h.aberto && (
                  <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <input
                      class="field"
                      aria-label={`${dia} abre`}
                      style={{ width: 84, padding: "0 8px", textAlign: "center" }}
                      value={h.inicio}
                      onInput={(e) => atualizar({
                        ...settings,
                        horarios: { ...settings.horarios, [String(i)]: { ...h, inicio: (e.target as HTMLInputElement).value } },
                      })}
                    />
                    <span style={{ color: "#57534C" }}>às</span>
                    <input
                      class="field"
                      aria-label={`${dia} fecha`}
                      style={{ width: 84, padding: "0 8px", textAlign: "center" }}
                      value={h.fim}
                      onInput={(e) => atualizar({
                        ...settings,
                        horarios: { ...settings.horarios, [String(i)]: { ...h, fim: (e.target as HTMLInputElement).value } },
                      })}
                    />
                  </span>
                )}
              </div>
            );
          })}

          <div style={{ display: "flex", gap: 12, marginTop: 16 }}>
            <div style={{ flex: 1 }}>
              <Campo id="cfg-ant" rotulo="Antecedência mínima (min)">
                <input
                  id="cfg-ant" class="field" inputMode="numeric" type="number" min={0}
                  value={settings.antecedencia_minima_min}
                  onInput={(e) => atualizar({ ...settings, antecedencia_minima_min: Number((e.target as HTMLInputElement).value) })}
                />
              </Campo>
            </div>
            <div style={{ flex: 1 }}>
              <Campo id="cfg-int" rotulo="Intervalo (min)">
                <input
                  id="cfg-int" class="field" inputMode="numeric" type="number" min={15}
                  value={settings.intervalo_min}
                  onInput={(e) => atualizar({ ...settings, intervalo_min: Number((e.target as HTMLInputElement).value) })}
                />
              </Campo>
            </div>
          </div>

          <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Lembretes e retorno</h2>
          <Campo id="cfg-jan" rotulo="Lembretes antes do horário (minutos, separados por vírgula)">
            <input
              id="cfg-jan" class="field" placeholder="1440, 120"
              value={settings.lembrete_janelas.join(", ")}
              onInput={(e) => {
                const nums = (e.target as HTMLInputElement).value.split(",").map((v) => Number(v.trim())).filter((n) => Number.isFinite(n) && n > 0);
                atualizar({ ...settings, lembrete_janelas: nums });
              }}
            />
          </Campo>
          <Campo id="cfg-ret" rotulo="Dias sem visita para entrar em Retorno">
            <input
              id="cfg-ret" class="field" inputMode="numeric" type="number" min={1}
              value={settings.retorno_dias}
              onInput={(e) => atualizar({ ...settings, retorno_dias: Number((e.target as HTMLInputElement).value) })}
            />
          </Campo>

          <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Sinal via Pix</h2>
          <Campo id="cfg-sinal-tipo" rotulo="Tipo de sinal">
            <select
              id="cfg-sinal-tipo" class="field"
              value={settings.sinal_tipo}
              onChange={(e) => atualizar({ ...settings, sinal_tipo: (e.target as HTMLSelectElement).value })}
            >
              <option value="nenhum">Sem sinal</option>
              <option value="fixo">Valor fixo (R$)</option>
              <option value="percentual">Percentual do total (%)</option>
            </select>
          </Campo>
          {settings.sinal_tipo !== "nenhum" && (
            <Campo id="cfg-sinal-v" rotulo="Valor do sinal">
              <input
                id="cfg-sinal-v" class="field" inputMode="decimal" type="number" min={0} step="0.01"
                value={settings.sinal_valor}
                onInput={(e) => atualizar({ ...settings, sinal_valor: Number((e.target as HTMLInputElement).value) })}
              />
            </Campo>
          )}

          <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Pix do salão</h2>
          <p class="subtitulo">O sinal cai nesta chave. Sem chave, a agenda não mostra Pix.</p>
          <Campo id="cfg-pix-chave" rotulo="Chave Pix (CPF/CNPJ só números, celular com +55, e-mail ou chave aleatória)">
            <input
              id="cfg-pix-chave" class="field" autoComplete="off" maxLength={77}
              value={settings.pix_chave ?? ""}
              onInput={(e) => atualizar({ ...settings, pix_chave: (e.target as HTMLInputElement).value })}
            />
          </Campo>
          <Campo id="cfg-pix-nome" rotulo="Nome de quem recebe">
            <input
              id="cfg-pix-nome" class="field" maxLength={25}
              value={settings.pix_nome ?? ""}
              onInput={(e) => atualizar({ ...settings, pix_nome: (e.target as HTMLInputElement).value })}
            />
          </Campo>
          <Campo id="cfg-pix-cidade" rotulo="Cidade">
            <input
              id="cfg-pix-cidade" class="field" maxLength={15}
              value={settings.pix_cidade ?? ""}
              onInput={(e) => atualizar({ ...settings, pix_cidade: (e.target as HTMLInputElement).value })}
            />
          </Campo>

          <button type="button" class="btn-primary" style={{ marginTop: 24 }} disabled={salvando} onClick={salvar}>
            {salvando ? "Salvando..." : "Salvar ajustes"}
          </button>
        </div>
      )}
      <PinCard />
    </Screen>
  );
}

/**
 * Trocar ou tirar o PIN do salão. Pede o PIN atual ou a senha da conta: com
 * a senha dá para tirar um PIN que a dona não lembra de ter criado. Depois
 * da troca, todas as outras sessões abertas saem.
 */
function PinCard() {
  const [credencial, setCredencial] = useState("");
  const [usarSenha, setUsarSenha] = useState(false);
  const [pin, setPin] = useState("");
  const [aviso, setAviso] = useState("");
  const [salvando, setSalvando] = useState(false);

  async function trocar() {
    setSalvando(true);
    setAviso("");
    try {
      const r = await api<{ token: string; tenant: string }>("POST", "/api/owner/pin", {
        ...(usarSenha ? { senha: credencial } : { pin_atual: credencial }),
        pin,
      });
      setToken(r.token, r.tenant ?? getTenant() ?? undefined);
      setCredencial("");
      setPin("");
      setAviso(pin ? "PIN trocado. As outras sessões abertas saíram." : "PIN tirado. As outras sessões abertas saíram.");
    } catch (e) {
      setAviso(mensagemDeErro(e));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div class="card" style={{ marginTop: 24 }}>
      <p style={{ margin: 0, fontWeight: 700 }}>PIN do salão</p>
      <p style={{ margin: "6px 0 0", color: "#57534C", fontSize: 14 }}>
        Para trocar, informe o PIN atual. Não lembra dele? Use a senha da conta. Deixe o PIN novo em branco para tirar o PIN.
      </p>
      {aviso && <Aviso texto={aviso} />}
      <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12 }}>
        <input type="checkbox" checked={usarSenha} onChange={(e) => setUsarSenha((e.target as HTMLInputElement).checked)} />
        Confirmar com a senha da conta
      </label>
      <Campo id="pin-credencial" rotulo={usarSenha ? "Senha da conta" : "PIN atual"}>
        <input
          id="pin-credencial" class="field" type="password"
          inputMode={usarSenha ? "text" : "numeric"}
          value={credencial}
          onInput={(e) => setCredencial((e.target as HTMLInputElement).value)}
        />
      </Campo>
      <Campo id="pin-novo" rotulo="PIN novo (6 a 8 números)">
        <input id="pin-novo" class="field" type="password" inputMode="numeric" maxLength={8} value={pin} onInput={(e) => setPin((e.target as HTMLInputElement).value)} />
      </Campo>
      <button type="button" class="btn-secondary" style={{ marginTop: 16 }} disabled={salvando || !credencial} onClick={trocar}>
        {salvando ? "Salvando..." : pin ? "Trocar o PIN" : "Tirar o PIN"}
      </button>
    </div>
  );
}
