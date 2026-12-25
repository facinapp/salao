/**
 * IP do pedido para as chaves de limite das rotas públicas.
 *
 * IPv4 vale inteiro. IPv6 vale pelo bloco /64: uma casa ou um celular
 * recebe um /64 inteiro da operadora e troca de endereço à vontade dentro
 * dele, então contar o endereço inteiro não limitaria ninguém (a cota do
 * grátis de um salão caía com 4 endereços vizinhos).
 */
import { ipDoPedido } from "../core/limite.ts";

/** Os 4 primeiros grupos (64 bits) de um IPv6, por extenso. "" se não for IPv6 válido. */
export function blocoIpv6(ip: string): string {
  const semZona = ip.split("%")[0].toLowerCase();
  // Sem ":" é IPv4; IPv4 dentro de IPv6 (::ffff:1.2.3.4) vale inteiro também.
  if (!semZona.includes(":") || semZona.includes(".")) return "";
  const partes = semZona.split("::");
  if (partes.length > 2) return "";
  const cabeca = partes[0] ? partes[0].split(":") : [];
  const cauda = partes.length === 2 && partes[1] ? partes[1].split(":") : [];
  const faltam = 8 - cabeca.length - cauda.length;
  if (faltam < 0 || (partes.length === 1 && faltam !== 0)) return "";
  const grupos = [...cabeca, ...Array(partes.length === 2 ? faltam : 0).fill("0"), ...cauda];
  if (grupos.length !== 8 || grupos.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return "";
  return grupos.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

export function ipParaLimite(c: Parameters<typeof ipDoPedido>[0]): string {
  const ip = ipDoPedido(c);
  return blocoIpv6(ip) || ip;
}
