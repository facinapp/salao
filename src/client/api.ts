/** Cliente HTTP mínimo do facin-salao (fetch + JSON). */

const TOKEN_KEY = "facin_token";
const TENANT_KEY = "facin_tenant";

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null, tenant?: string): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
    if (tenant) localStorage.setItem(TENANT_KEY, tenant);
    else if (!token) localStorage.removeItem(TENANT_KEY);
  } catch { /* sem storage — segue sem sessão */ }
}

export function getTenant(): string | null {
  try {
    return localStorage.getItem(TENANT_KEY);
  } catch {
    return null;
  }
}

function pareceIngles(texto: string): boolean {
  return /^(failed to fetch|network\s*error|internal server error|unauthorized|not found|bad request|forbidden|error\b)/i.test(texto)
    || /\b(failed to fetch|unauthorized|not found|internal server error)\b/i.test(texto);
}

function textoDoServidor(status: number, data: unknown): string {
  const raw = typeof (data as { error?: unknown })?.error === "string"
    ? (data as { error: string }).error.trim()
    : "";
  if (raw && !pareceIngles(raw)) return raw;
  if (status === 401) return "Entre de novo para continuar.";
  if (status === 403) return "Você não pode abrir isto.";
  if (status === 404) return "Não encontramos o que você pediu.";
  if (status === 409) return "Isso conflita com algo que já existe.";
  if (status >= 500) return "O salão não respondeu. Tente de novo.";
  return "Não deu certo. Tente de novo.";
}

export function mensagemDeErro(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  return "Não deu certo. Tente de novo.";
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = getToken();
  const tenant = getTenant();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (tenant) headers["x-facin-tenant"] = tenant;
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("Sem conexão. Tente de novo.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(textoDoServidor(res.status, data));
  return data as T;
}

export interface Servico {
  id: number;
  name: string;
  description: string;
  duration: number;
  price: number;
  capacidade: number;
  color: string;
  category: string;
}

export interface Profissional {
  id: number;
  name: string;
  title: string;
  color?: string;
  comissao_percent?: number;
}

export interface Cliente {
  id: number;
  name: string;
  email: string;
  phone: string;
  nao_receber_whatsapp?: number;
}

export interface Produto {
  id: number;
  name: string;
  brand: string;
  category: string;
  price: number;
  cost: number;
  stock: number;
}

export interface Pacote {
  id: number;
  nome: string;
  servicos_inclusos: number;
  preco: number;
  validade_dias: number;
  ativo: number;
}

export interface Agendamento {
  id: number;
  identifier: string;
  cliente_id: number;
  servico_id: number;
  profissional_id: number;
  scheduled_date: string;
  start_time: string;
  end_time: string;
  status: string;
  origem: string;
  observacoes: string;
  termo_aceito: number;
  total: number;
  forma_pagamento: string;
  comissao_valor: number;
  credito_origem: string;
  sinal_valor: number;
  sinal_status: string;
  cliente_name?: string;
  cliente_phone?: string;
  servico_name?: string;
  profissional_name?: string;
}

export interface FilaItem {
  id: number;
  agendamento_id: number;
  identifier: string;
  cliente_name: string;
  cliente_phone: string;
  tipo: string;
  janela_min: number | null;
  mensagem: string;
  enviar_apos: string;
  status: string;
  whatsapp_link: string;
  scheduled_date: string;
  start_time: string;
}
