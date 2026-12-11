/**
 * Plano do salão: leitura, ativação manual e o resumo pago por período.
 * Sem cobrança, sem gateway.
 */
import { Hono } from "hono";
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

plgRoutes.post("/api/owner/plano", async (c) => {
  if (!(await requireOwner(c))) return c.json({ error: "Login necessário." }, 401);
  const body = await c.req.json().catch(() => null) as {
    plano?: string; usuarios_extras?: number; unidades_extras?: number;
  } | null;
  if (!body) return c.json({ error: "Dados inválidos." }, 400);
  const result = await definirPlanoManual(tenantId(c), {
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
