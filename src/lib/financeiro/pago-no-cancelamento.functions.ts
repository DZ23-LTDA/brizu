import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { PagoDoAtendimento } from "@/lib/financeiro/pago-no-cancelamento";

const uuid = z.string().uuid();

/**
 * Antes de a EQUIPE cancelar: há valor pago online e não devolvido? customer_payments só é
 * lido pela dona e pela sócia (RLS), então a recepção cancelava sem saber. Responde a quem
 * opera a agenda e ao profissional do próprio atendimento; o id do pagamento vai só para
 * quem a rota de estorno aceita (a dona ou a sócia).
 */
export const pagoDoAtendimento = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; appointmentId: string }) =>
    z.object({ shopId: uuid, appointmentId: uuid }).parse(d),
  )
  .handler(
    async ({
      data,
      context,
    }): Promise<{ ok: true; pago: PagoDoAtendimento | null } | { ok: false }> => {
      const { data: atendimento, error } = await context.supabase
        .from("appointments")
        .select("id")
        .eq("id", data.appointmentId)
        .eq("shop_id", data.shopId)
        .maybeSingle();
      if (error) throw new Error(`pago_no_cancelamento: ${error.message}`);
      if (!atendimento) return { ok: false };

      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { papelNoAtendimento } = await import("@/lib/agenda/quem-mexe-no-atendimento.server");
      const papel = await papelNoAtendimento(
        supabaseAdmin,
        data.shopId,
        data.appointmentId,
        context.userId,
      );
      if (!papel) return { ok: false };

      const { pagoComSaldo } = await import("@/lib/financeiro/pago-no-cancelamento.server");
      const pago = await pagoComSaldo(supabaseAdmin, data.shopId, data.appointmentId);
      if (!pago) return { ok: true, pago: null };
      const { data: dona, error: erroDona } = await context.supabase.rpc("brizu_dona_da_loja", {
        _shop_id: data.shopId,
        _user_id: context.userId,
      });
      if (erroDona) throw new Error(`pago_no_cancelamento: ${erroDona.message}`);
      return {
        ok: true,
        pago: { saldoCentavos: pago.saldoCentavos, pagamentoId: dona === true ? pago.id : null },
      };
    },
  );

/**
 * Antes de o CLIENTE cancelar pela conta: quanto ele pagou online. Só para o dono do
 * agendamento (eh_agendamento_do_usuario, a régua de cancel_appointment), e só o valor.
 */
export const pagoDoMeuAgendamento = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { appointmentId: string }) => z.object({ appointmentId: uuid }).parse(d))
  .handler(
    async ({ data, context }): Promise<{ ok: true; saldoCentavos: number } | { ok: false }> => {
      const { data: ag, error } = await context.supabase
        .from("appointments")
        .select("shop_id, client_id, agendado_por")
        .eq("id", data.appointmentId)
        .maybeSingle();
      if (error) throw new Error(`pago_no_cancelamento: ${error.message}`);
      if (!ag) return { ok: false };
      const { data: meu, error: erroMeu } = await context.supabase.rpc(
        "eh_agendamento_do_usuario",
        {
          _client_id: ag.client_id as string,
          _agendado_por: ag.agendado_por as string,
        },
      );
      if (erroMeu) throw new Error(`pago_no_cancelamento: ${erroMeu.message}`);
      if (meu !== true) return { ok: false };

      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { pagoComSaldo } = await import("@/lib/financeiro/pago-no-cancelamento.server");
      const pago = await pagoComSaldo(supabaseAdmin, ag.shop_id, data.appointmentId);
      return { ok: true, saldoCentavos: pago?.saldoCentavos ?? 0 };
    },
  );
