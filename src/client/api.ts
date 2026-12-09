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
  } catch { /* sem storage — segue sem sessão */ }
}

export function getTenant(): string | null {
  try {
    return localStorage.getItem(TENANT_KEY);
  } catch {
    return null;
  }
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Erro ${res.status}`);
  }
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
  assinante?: number;
  assinatura_desde?: string;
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
