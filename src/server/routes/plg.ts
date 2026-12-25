/**
 * Plano do salão: leitura, ativação manual pelo suporte e o resumo pago
 * por período. O plano pago do dono vem do thelinkpays.
 */
import { Hono } from "hono";
import { get } from "../db.ts";
import { tenantId } from "../lib/tenancy.ts";
import { requireOwner } from "../lib/auth.ts";
import { isValidDateBR } from "../../shared/format.ts";
import {
  definirPlanoManual, estadoPlano, MSG_RELATORIO, planoPago, relatorioPeriodo, lerPlano,
} from "../lib/plg.ts";

export const plgRoutes = new Hono();

plgRoutes.get("/api/owner/plano", async (c) => {
  if (!(await requireOwner(c))) return c.json({ error: "Login necessário." }, 401);
  return c.json(await estadoPlano(tenantId(c)));
});

/** Comparação em tempo constante para o segredo do suporte. */
function segredoConfere(esperado: string, recebido: string): boolean {
  const a = new TextEncoder().encode(esperado);
  const b = new TextEncoder().encode(recebido);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/**
 * Ativação manual do plano pelo suporte do facin (nunca pelo dono).
 * Protegida pelo segredo FACIN_SUPORTE_TOKEN no header `x-facin-suporte`;
 * sem o segredo configurado no Worker, a rota fica desligada (503).
 * O salão vem de `?tenant=` ou `x-facin-tenant` e tem de existir.
 */
plgRoutes.post("/api/suporte/plano", async (c) => {
  const segredo = (c.env as Record<string, unknown> | undefined)?.FACIN_SUPORTE_TOKEN;
  const esperado = typeof segredo === "string" ? segredo : "";
  if (!esperado) return c.json({ error: "A ativação manual do plano não está ligada neste ambiente." }, 503);
  if (!segredoConfere(esperado, c.req.header("x-facin-suporte") ?? "")) {
    return c.json({ error: "Acesso do suporte inválido." }, 401);
  }
  // O salão tem de vir explícito: sem ele, o tenantId cairia no `default`.
  if (!c.req.query("tenant") && !c.req.header("x-facin-tenant")) {
    return c.json({ error: "Informe o salão (?tenant=)." }, 400);
  }
  const tenant = tenantId(c as never);
  const existe = await get<{ tenant_id: string }>("SELECT tenant_id FROM tenants WHERE tenant_id = ?", [tenant]).catch(() => null);
  if (!existe) return c.json({ error: "Salão não encontrado." }, 404);
  const body = await c.req.json().catch(() => null) as {
    plano?: string; usuarios_extras?: number; unidades_extras?: number;
  } | null;
  if (!body) return c.json({ error: "Dados inválidos." }, 400);
  const result = await definirPlanoManual(tenant, {
    plano: body.plano,
    usuariosExtras: body.usuarios_extras,
    unidadesExtras: body.unidades_extras,
  });
  if (!result.ok) return c.json({ error: result.error }, 400);
  return c.json({ ok: true, ...result.estado });
});

plgRoutes.get("/api/owner/relatorio", async (c) => {
  if (!(await requireOwner(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const row = await lerPlano(tenant);
  if (!planoPago(row)) return c.json({ error: MSG_RELATORIO }, 403);
  const de = c.req.query("de") ?? "";
  const ate = c.req.query("ate") ?? "";
  if (!isValidDateBR(de) || !isValidDateBR(ate) || de > ate) {
    return c.json({ error: "Informe o período com data de início e data de fim." }, 400);
  }
  const rel = await relatorioPeriodo(tenant, de, ate);
  return c.json({
    disponivel: true,
    de,
    ate,
    receita: rel.receita,
    por_profissional: rel.porProfissional,
    por_servico: rel.porServico,
  });
});
