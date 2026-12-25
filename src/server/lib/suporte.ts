/**
 * Segredo do suporte do facin (`FACIN_SUPORTE_TOKEN`, header `x-facin-suporte`).
 *
 * Abre o que o dono nunca abre sozinho: ativar o plano manualmente e criar o
 * primeiro PIN do piloto `default`. Sem o segredo configurado no Worker,
 * nada disso funciona.
 */

type Ctx = { env?: unknown; req: { header: (name: string) => string | undefined } };

/** Comparação em tempo constante para o segredo do suporte. */
export function segredoConfere(esperado: string, recebido: string): boolean {
  const a = new TextEncoder().encode(esperado);
  const b = new TextEncoder().encode(recebido);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/** O segredo configurado no Worker ("" quando não há). */
export function segredoDoSuporte(c: Ctx): string {
  const segredo = (c.env as Record<string, unknown> | undefined)?.FACIN_SUPORTE_TOKEN;
  return typeof segredo === "string" ? segredo : "";
}

/** O pedido traz o segredo do suporte (e o Worker tem um)? */
export function pedidoDoSuporte(c: Ctx): boolean {
  const esperado = segredoDoSuporte(c);
  if (!esperado) return false;
  return segredoConfere(esperado, c.req.header("x-facin-suporte") ?? "");
}
