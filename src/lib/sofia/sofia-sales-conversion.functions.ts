// Sofia Sales Engine — aviso de conversão (PR-028).
//
// A tela da equipe avisa o motor de vendas que um agendamento nasceu, para a
// oportunidade daquele cliente contar como convertida (`attemptOpportunityConversion`).
//
// Quem chama só diz QUAL agendamento. Cliente, horário da criação e loja vêm do
// registro: antes vinham de quem chamava, e qualquer conta marcava como convertida a
// oportunidade de um cliente de outra loja (R64, V14).
// Nunca lança para a tela: devolve só a contagem, sem dado pessoal.

import { z } from "zod";
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const inputSchema = z.object({ shopId: z.string().uuid(), appointmentId: z.string().uuid() });

type ResultadoDaConversao = { ok: boolean; converted: number; reason?: string };

export const notifyBookingForConversion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: z.infer<typeof inputSchema>) => inputSchema.parse(d))
  .handler(async ({ data, context }): Promise<ResultadoDaConversao> => {
    try {
      const { data: ehDaEquipe } = await context.supabase.rpc("is_shop_member", {
        _shop_id: data.shopId,
        _user_id: context.userId,
      });
      if (ehDaEquipe !== true) return { ok: false, converted: 0, reason: "forbidden" };

      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: agendamento, error } = await supabaseAdmin
        .from("appointments")
        .select("client_id, created_at, status")
        .eq("id", data.appointmentId)
        .eq("shop_id", data.shopId)
        .maybeSingle();
      if (error) return { ok: false, converted: 0, reason: "read_failed" };
      if (!agendamento?.client_id || agendamento.status === "canceled")
        return { ok: false, converted: 0, reason: "sem_agendamento" };

      const { attemptOpportunityConversion } =
        await import("@/lib/sofia/sofia-sales-hint-persistence.server");
      const res = await attemptOpportunityConversion({
        shopId: data.shopId,
        customerId: agendamento.client_id,
        bookingCreatedAt: new Date(agendamento.created_at),
        source: "admin_quick_booking",
      });
      return { ok: true, converted: res.converted, reason: res.reason };
    } catch (err) {
      return { ok: false, converted: 0, reason: err instanceof Error ? err.name : "exception" };
    }
  });
