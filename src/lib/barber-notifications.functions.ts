import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { paraEnvioWhatsApp } from "@/lib/comum/phone";
import { pedidoDeAvaliacao } from "@/lib/atendimento/mensagens-whatsapp";
import { avaliacao } from "@/lib/atendimento/finalidade-do-envio";
import { logger } from "@/lib/infra/logger";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function loadDeps() {
  const [{ supabaseAdmin }, evo] = await Promise.all([
    import("@/integrations/supabase/client.server"),
    import("./atendimento/evolution.server"),
  ]);
  return { supabaseAdmin, evo };
}

type AppointmentCtx = {
  id: string;
  shop_id: string;
  starts_at: string;
  status: string;
  survey_sent_at: string | null;
  client_id: string | null;
  client: { name: string; phone: string } | null;
  shop: { name: string } | null;
};

async function loadAppointment(
  supabase: Awaited<ReturnType<typeof loadDeps>>["supabaseAdmin"],
  appointmentId: string,
): Promise<AppointmentCtx> {
  const { data, error } = await supabase
    .from("appointments")
    .select(
      "id, shop_id, starts_at, status, survey_sent_at, client_id, clients(name, phone), shops(name)",
    )
    .eq("id", appointmentId)
    .single();
  if (error || !data) throw new Error(`appointment not found: ${appointmentId}`);
  const d = data as unknown as {
    id: string;
    shop_id: string;
    starts_at: string;
    status: string;
    survey_sent_at: string | null;
    client_id: string | null;
    clients: { name: string; phone: string } | null;
    shops: { name: string } | null;
  };
  return {
    id: d.id,
    shop_id: d.shop_id,
    starts_at: d.starts_at,
    status: d.status,
    survey_sent_at: d.survey_sent_at,
    client_id: d.client_id,
    client: d.clients ? { name: d.clients.name, phone: d.clients.phone } : null,
    shop: d.shops ? { name: d.shops.name } : null,
  };
}

const PesquisaSchema = z.object({
  appointmentId: z.string().uuid(),
  // pedir de novo a quem já recebeu: só a gerência, e a marca é atualizada
  reenviar: z.boolean().optional(),
});

export const sendPostServiceSurvey = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => PesquisaSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin, evo } = await loadDeps();
    const apt = await loadAppointment(supabaseAdmin, data.appointmentId);
    // pedem a avaliação a equipe que opera a agenda e o profissional só no PRÓPRIO
    // atendimento; o resto (outro profissional, o cliente, quem não é da loja) não
    const { papelNoAtendimento } = await import("@/lib/agenda/quem-mexe-no-atendimento.server");
    const papel = await papelNoAtendimento(supabaseAdmin, apt.shop_id, apt.id, context.userId);
    if (!papel) throw new Error("forbidden: not allowed for this appointment");
    if (data.reenviar) {
      const { data: gestao, error } = await supabaseAdmin.rpc("is_shop_manager", {
        _shop_id: apt.shop_id,
        _user_id: context.userId,
      });
      if (error) throw new Error(`manager check failed: ${error.message}`);
      if (gestao !== true) throw new Error("forbidden: only the shop management resends");
    }
    // só depois do atendimento concluído
    if (apt.status !== "completed") return { skipped: "not_completed" as const };
    if (apt.survey_sent_at && !data.reenviar) return { skipped: "already_sent" as const };
    if (!apt.client?.phone) return { skipped: "no_phone" as const };
    const phone = paraEnvioWhatsApp(apt.client.phone);
    if (!phone) return { skipped: "invalid_phone" as const };
    const text = pedidoDeAvaliacao({ nome: apt.client.name, loja: apt.shop?.name });
    // quem pediu para sair não recebe pedido de avaliação (portão do envio, F27-10)
    if (!apt.client_id) return { skipped: "no_client" as const };

    // uma vez só: a marca é tomada ANTES do envio, numa troca condicional no próprio UPDATE
    // (só grava se a marca ainda é a que foi lida): dois pedidos ao mesmo tempo, inclusive
    // dois reenvios da gerência, não enviam duas vezes. O reenvio troca a marca antiga.
    const marca = new Date().toISOString();
    const tomar = supabaseAdmin
      .from("appointments")
      .update({ survey_sent_at: marca })
      .eq("id", apt.id)
      .eq("status", "completed");
    const condicional =
      apt.survey_sent_at === null
        ? tomar.is("survey_sent_at", null)
        : tomar.eq("survey_sent_at", apt.survey_sent_at);
    const { data: tomada, error: erroDaMarca } = await condicional.select("id");
    if (erroDaMarca) throw new Error(`survey mark failed: ${erroDaMarca.message}`);
    if (!tomada || tomada.length === 0) return { skipped: "already_sent" as const };

    const devolverMarca = async () => {
      const { error } = await supabaseAdmin
        .from("appointments")
        .update({ survey_sent_at: apt.survey_sent_at })
        .eq("id", apt.id)
        .eq("survey_sent_at", marca);
      // fica como enviada sem ter saído: só o reenvio da gerência resolve, então não some calado
      if (error) {
        logger.error("[pesquisa] não devolveu a marca do pedido que não saiu", {
          appointmentId: apt.id,
          code: error.code,
        });
      }
    };
    let result: Awaited<ReturnType<typeof evo.sendTextForShop>>;
    try {
      result = await evo.sendTextForShop(apt.shop_id, phone, text, {
        finalidade: avaliacao(apt.client_id),
      });
    } catch (e) {
      // sendTextForShop trata o erro do POST por dentro (devolve "send_error"); o que escapa
      // vem de antes dele (portão, instância): certamente não saiu, então a marca volta
      await devolverMarca();
      throw e;
    }
    // a marca só volta quando o envio CERTAMENTE não saiu (portão, provedor recusou, sem
    // instância): "send_error" é incerto (pode ter chegado) e fica marcado, para não mandar
    // duas vezes; a gerência pode reenviar se o cliente disser que não recebeu
    if (!result.sent && result.skipped !== "send_error") await devolverMarca();
    if (result.skipped === "envio_bloqueado") return { skipped: "opt_out" as const };
    return result;
  });
