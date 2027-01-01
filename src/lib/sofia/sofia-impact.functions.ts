// Métricas de impacto da IA Sofia.
// Fonte: public.sofia_actions (kind='appointment_create', status='succeeded').
import { diaNaLoja, horaNaLoja } from "@/lib/shop-clock";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { lerFusoDaLoja } from "@/lib/loja/fuso-da-loja.server";
import { lerTudoPorId } from "@/lib/comum/leitura-paginada";

const MINUTOS_POR_AGENDAMENTO_MANUAL = 4;

export const getSofiaImpactMetrics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; days?: number }) =>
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

    const fuso = await lerFusoDaLoja(context.supabase, data.shopId);

    // RLS já restringe a leitura aos shops do usuário autenticado.
    const { data: list, error } = await lerTudoPorId<{
      id: string;
      executed_at: string;
      appointment_id: string | null;
      appointments: { price: number | null } | null;
    }>(() =>
      context.supabase
        .from("sofia_actions")
        .select("id, executed_at, appointment_id, appointments(price)")
        .eq("shop_id", data.shopId)
        .eq("kind", "appointment_create")
        .eq("status", "succeeded")
        .gte("executed_at", since),
    );

    if (list === null) throw error;

    const totalAgendamentos = list.length;
    const horasEconomizadas = (totalAgendamentos * MINUTOS_POR_AGENDAMENTO_MANUAL) / 60;

    let faturamentoMadrugada = 0;
    const porDia: Record<string, { agendamentos: number; faturamento: number }> = {};

    for (const a of list) {
      if (!a.executed_at) continue;
      const hour = horaNaLoja(a.executed_at, fuso);
      const isMadrugada = hour >= 22 || hour < 8;
      const price = Number(a.appointments?.price ?? 0);

      if (isMadrugada) faturamentoMadrugada += price;

      const day = diaNaLoja(a.executed_at, fuso);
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
