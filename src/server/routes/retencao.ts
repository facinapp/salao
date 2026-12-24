/**
 * Retenção — rotas do dono: quem não aparece há um tempo ("Hora de
 * voltar"), com a mensagem pronta de retorno via wa.me.
 */
import { Hono } from "hono";
import { tenantId } from "../lib/tenancy.ts";
import { requireOwner } from "../lib/auth.ts";
import { getSettings, nomeDaLoja } from "../lib/settings.ts";
import { listarRetorno } from "../lib/retencao.ts";
import { retornoMessage, waMeLink } from "../../shared/mensagens.ts";

export const retencaoRoutes = new Hono();

async function guard(c: Parameters<typeof requireOwner>[0]) {
  return (await requireOwner(c)) !== null;
}

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

retencaoRoutes.get("/api/retencao/retorno", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  const shopName = await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined);
  const rows = await listarRetorno(tenant, settings.retorno_dias, todayISO());
  const lista = rows.map((r) => {
    const mensagem = retornoMessage({
      shopName,
      clientName: r.cliente_name,
      diasSemVisita: r.dias_sem_visita,
    });
    return { ...r, mensagem, whatsapp_link: waMeLink(r.cliente_phone, mensagem) };
  });
  return c.json({ retorno_dias: settings.retorno_dias, lista });
});
