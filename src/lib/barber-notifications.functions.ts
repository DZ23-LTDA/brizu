import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { paraEnvioWhatsApp } from "@/lib/comum/phone";
import { pedidoDeAvaliacao } from "@/lib/atendimento/mensagens-whatsapp";
import { avaliacao } from "@/lib/atendimento/finalidade-do-envio";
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
    .select("id, shop_id, starts_at, status, client_id, clients(name, phone), shops(name)")
    .eq("id", appointmentId)
    .single();
  if (error || !data) throw new Error(`appointment not found: ${appointmentId}`);
  const d = data as unknown as {
    id: string;
    shop_id: string;
    starts_at: string;
    status: string;
    client_id: string | null;
    clients: { name: string; phone: string } | null;
    shops: { name: string } | null;
  };
  return {
    id: d.id,
    shop_id: d.shop_id,
    starts_at: d.starts_at,
    status: d.status,
    client_id: d.client_id,
    client: d.clients ? { name: d.clients.name, phone: d.clients.phone } : null,
    shop: d.shops ? { name: d.shops.name } : null,
  };
}

async function assertShopMember(shopId: string, userId: string): Promise<void> {
  const { supabaseAdmin } = await loadDeps();
  const { data, error } = await supabaseAdmin.rpc("is_shop_member", {
    _shop_id: shopId,
    _user_id: userId,
  });
  if (error) throw new Error(`membership check failed: ${error.message}`);
  if (!data) throw new Error("forbidden: not a shop member");
}

const IdSchema = z.object({ appointmentId: z.string().uuid() });

export const sendPostServiceSurvey = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => IdSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin, evo } = await loadDeps();
    const apt = await loadAppointment(supabaseAdmin, data.appointmentId);
    await assertShopMember(apt.shop_id, context.userId);
    if (!apt.client?.phone) return { skipped: "no_phone" as const };
    const phone = paraEnvioWhatsApp(apt.client.phone);
    if (!phone) return { skipped: "invalid_phone" as const };
    const text = pedidoDeAvaliacao({ nome: apt.client.name, loja: apt.shop?.name });
    // quem pediu para sair não recebe pedido de avaliação (portão do envio, F27-10)
    if (!apt.client_id) return { skipped: "no_client" as const };
    const result = await evo.sendTextForShop(apt.shop_id, phone, text, {
      finalidade: avaliacao(apt.client_id),
    });
    if (result.skipped === "envio_bloqueado") return { skipped: "opt_out" as const };
    if (result.sent) {
      await supabaseAdmin
        .from("appointments")
        .update({ survey_sent_at: new Date().toISOString() })
        .eq("id", apt.id);
    }
    return result;
  });
