import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Item 1.281: o estabelecimento já recebeu um agendamento feito pelo CLIENTE? Só sim ou não, e só para
 * a gestão dele. Os dois rastros que só o cliente deixa: o evento da rota pública (booking_completed,
 * link e assistente) e o marcador da reserva pelo WhatsApp (WHATSAPP_BOOKING_CREATED, na mesma
 * transação da reserva). O lançamento da equipe não grava nenhum dos dois. Cancelamento depois não
 * desfaz: o caminho já funcionou.
 */
export const jaRecebeuAgendamentoDeCliente = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    // antes de qualquer leitura pelo servidor: só a gestão DESTE estabelecimento
    const { data: gere, error: erroGerencia } = await context.supabase.rpc("is_shop_manager", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    if (erroGerencia) throw new Error("Não foi possível conferir agora.");
    if (gere !== true) throw new Error("forbidden");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [link, whatsapp] = await Promise.all([
      supabaseAdmin
        .from("marketplace_analytics")
        .select("id", { count: "exact", head: true })
        .eq("shop_id", data.shopId)
        .eq("event_type", "booking_completed"),
      supabaseAdmin
        .from("domain_events")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", data.shopId)
        .eq("event_type", "WHATSAPP_BOOKING_CREATED"),
    ]);
    if ((link.count ?? 0) > 0 || (whatsapp.count ?? 0) > 0) return { ja: true };
    // "não" só com as duas leituras inteiras: na dúvida, erro, e o cartão não aparece
    if (link.error || whatsapp.error || link.count === null || whatsapp.count === null) {
      throw new Error("Não foi possível conferir agora.");
    }
    return { ja: false };
  });
