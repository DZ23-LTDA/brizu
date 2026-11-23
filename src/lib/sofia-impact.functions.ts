// Métricas de impacto da IA Sofia.
// Fonte: public.sofia_actions (kind='appointment_create', status='succeeded').
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const MINUTOS_POR_AGENDAMENTO_MANUAL = 4;
const SHOP_TZ = "America/Sao_Paulo";

/** Retorna a hora local (0-23) de um ISO timestamp no fuso da loja (America/Sao_Paulo). */
function localHour(iso: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: SHOP_TZ,
    hour: "2-digit",
    hour12: false,
  }).formatToParts(new Date(iso));
  const h = parts.find((p) => p.type === "hour")?.value ?? "0";
  // "24" pode aparecer em alguns runtimes; normaliza para 0.
  const n = parseInt(h, 10);
  return n === 24 ? 0 : n;
}

/** YYYY-MM-DD no fuso da loja. */
function localDay(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: SHOP_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

export const getSofiaImpactMetrics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string; days?: number }) =>
    z
      .object({
        shopId: z.string().uuid(),
        days: z.number().int().min(1).max(365).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const days = data.days ?? 30;
    const since = new Date(Date.now() - days * 86_400_000).toISOString();

    // RLS já restringe a leitura aos shops do usuário autenticado.
    const { data: actions, error } = await context.supabase
      .from("sofia_actions")
      .select("id, executed_at, appointment_id, appointments(price)")
      .eq("shop_id", data.shopId)
      .eq("kind", "appointment_create")
      .eq("status", "succeeded")
      .gte("executed_at", since);

    if (error) throw error;

    const list = (actions ?? []) as Array<{
      id: string;
      executed_at: string;
      appointment_id: string | null;
      appointments: { price: number | null } | null;
    }>;

    const totalAgendamentos = list.length;
    const horasEconomizadas = (totalAgendamentos * MINUTOS_POR_AGENDAMENTO_MANUAL) / 60;

    let faturamentoMadrugada = 0;
    const porDia: Record<string, { agendamentos: number; faturamento: number }> = {};

    for (const a of list) {
      if (!a.executed_at) continue;
      const hour = localHour(a.executed_at);
      const isMadrugada = hour >= 22 || hour < 8;
      const price = Number(a.appointments?.price ?? 0);

      if (isMadrugada) faturamentoMadrugada += price;

      const day = localDay(a.executed_at);
      porDia[day] ??= { agendamentos: 0, faturamento: 0 };
      porDia[day].agendamentos += 1;
      porDia[day].faturamento += price;
    }

    const serieDiaria = Object.entries(porDia)
      .map(([date, v]) => ({ date, ...v }))
      .sort((a, b) => a.date.localeCompare(b.date));

    return {
      totalAgendamentos,
      horasEconomizadas,
      faturamentoMadrugada,
      serieDiaria,
      days,
    };
  });
