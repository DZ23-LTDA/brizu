// Sofia Barber — AI chat + insights via Lovable AI Gateway
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

const ChatSchema = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant", "system"]), content: z.string() }))
    .min(1)
    .max(50),
  shopId: z.string().uuid(),
});

type Appt = { id: string; status: string; starts_at: string; price: number | null };
type Client = {
  id: string;
  reliability_score: number | null;
  total_no_shows: number | null;
};
type NoShow = { id: string; charge_amount: number | null; created_at: string };

async function loadShopContext(
  supabase: import("@/lib/platform-auth.server").TypedSupabase,
  shopId: string,
) {
  const now = new Date();
  const start = new Date(now.getTime() - 30 * 86400000).toISOString();
  // "inativo" e medido em 60 dias, janela maior que a dos indicadores.
  const ativoDesde = new Date(now.getTime() - 60 * 86400000).toISOString();
  const [appts, clients, noShows, visitasRecentes] = await Promise.all([
    supabase
      .from("appointments")
      .select("id, status, starts_at, price")
      .eq("shop_id", shopId)
      .gte("starts_at", start),
    supabase.from("clients").select("id, reliability_score, total_no_shows").eq("shop_id", shopId),
    supabase
      .from("barber_no_show_events")
      .select("id, charge_amount, created_at")
      .eq("shop_id", shopId)
      .gte("created_at", start),
    // clients nao tem last_visit_at: quem visitou sai dos proprios agendamentos.
    supabase
      .from("appointments")
      .select("client_id")
      .eq("shop_id", shopId)
      .gte("starts_at", ativoDesde)
      .not("client_id", "is", null),
  ]);
  // Este objeto entra LITERALMENTE no prompt da Sofia. Consulta que falha e cai
  // em `?? []` faz a IA aconselhar sobre uma barbearia de zeros -- foi
  // exatamente o que aconteceu enquanto o select pedia colunas inexistentes
  // (price_cents, last_visit_at, charge_amount_cents). Errar alto e melhor do
  // que aconselhar com confianca sobre dados falsos.
  const falha = [appts, clients, noShows, visitasRecentes].find((r) => r.error);
  if (falha?.error) throw new Error(`contexto da Sofia indisponivel: ${falha.error.message}`);

  const a: Appt[] = (appts.data ?? []) as unknown as Appt[];
  const c: Client[] = (clients.data ?? []) as unknown as Client[];
  const ns: NoShow[] = (noShows.data ?? []) as unknown as NoShow[];
  const completed = a.filter((x) => x.status === "completed");
  // appointments.price e barber_no_show_events.charge_amount sao NUMERIC em
  // REAIS (35, 40, 90...), nao centavos: dividir por 100 aqui deixaria a
  // receita 100x menor.
  const revenue = completed.reduce((s, x) => s + Number(x.price ?? 0), 0);
  const noShowCount = a.filter((x) => x.status === "no_show").length;
  const showRate = a.length ? ((a.length - noShowCount) / a.length) * 100 : 100;
  const visitantes = new Set(
    ((visitasRecentes.data ?? []) as unknown as { client_id: string | null }[])
      .map((r) => r.client_id)
      .filter((id): id is string => Boolean(id)),
  );
  const inactive = c.filter((x) => !visitantes.has(x.id)).length;
  const protectedRevenue = ns.reduce((s, x) => s + Number(x.charge_amount ?? 0), 0);
  return {
    period_days: 30,
    total_appointments: a.length,
    completed: completed.length,
    no_shows: noShowCount,
    show_rate_pct: Math.round(showRate),
    revenue_brl: revenue,
    protected_revenue_brl: protectedRevenue,
    total_clients: c.length,
    inactive_60d: inactive,
  };
}

export const sofiaChat = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ChatSchema.parse(d))
  .handler(async ({ data, context }) => {
    const ctx = await loadShopContext(context.supabase, data.shopId);
    const system = `Você é a Sofia, assistente de IA da DZ23 Barber. Responda em português brasileiro, de forma direta e prática. Use os dados reais da barbearia abaixo para embasar respostas. Foque em: retenção, receita, ocupação, no-show, campanhas.\n\nDADOS (últimos 30 dias):\n${JSON.stringify(ctx, null, 2)}`;
    const { aiChat } = await import("@/lib/ai/ai-router.server");
    const result = await aiChat({
      system,
      messages: data.messages as { role: "system" | "user" | "assistant"; content: string }[],
      task: "primary",
      feature: "sofia_dashboard_chat",
      shopId: data.shopId,
      userId: context.userId,
    });
    if (!result.ok) throw new Error(`AI router: ${result.error ?? "falha"}`);
    const reply = result.text || "(sem resposta)";
    return { reply, context: ctx };
  });

export const sofiaInsights = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const ctx = await loadShopContext(context.supabase, data.shopId);
    const insights: {
      type: string;
      title: string;
      description: string;
      severity: "info" | "warn" | "success";
    }[] = [];
    if (ctx.show_rate_pct < 85) {
      insights.push({
        type: "no_show",
        title: "Taxa de comparecimento abaixo do ideal",
        description: `${ctx.show_rate_pct}% nos últimos 30d. Endureça a política de cancelamento e ative lembretes 24h antes.`,
        severity: "warn",
      });
    } else {
      insights.push({
        type: "no_show",
        title: "Excelente taxa de comparecimento",
        description: `${ctx.show_rate_pct}% — mantenha a régua atual.`,
        severity: "success",
      });
    }
    if (ctx.inactive_60d > 0) {
      insights.push({
        type: "retention",
        title: `${ctx.inactive_60d} clientes inativos`,
        description: `Sem agendar há +60 dias. Sugestão: campanha de reativação WhatsApp com 15% off.`,
        severity: "warn",
      });
    }
    if (ctx.protected_revenue_brl > 0) {
      insights.push({
        type: "revenue",
        title: "Receita protegida",
        description: `R$ ${ctx.protected_revenue_brl.toFixed(2)} recuperados de cobranças de no-show.`,
        severity: "success",
      });
    }
    insights.push({
      type: "forecast",
      title: "Projeção de receita (próx. 30d)",
      description: `R$ ${(ctx.revenue_brl * 1.05).toFixed(2)} (+5% sobre o período atual).`,
      severity: "info",
    });
    return { insights, context: ctx };
  });
