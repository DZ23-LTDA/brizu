import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function loadDeps() {
  const [{ supabaseAdmin }, evo] = await Promise.all([
    import("@/integrations/supabase/client.server"),
    import("./evolution.server"),
  ]);
  return { supabaseAdmin, evo };
}

type AppointmentCtx = {
  id: string;
  shop_id: string;
  starts_at: string;
  status: string;
  client: { name: string; phone: string } | null;
  shop: { name: string } | null;
};

async function loadAppointment(
  supabase: Awaited<ReturnType<typeof loadDeps>>["supabaseAdmin"],
  appointmentId: string,
): Promise<AppointmentCtx> {
  const { data, error } = await supabase
    .from("appointments")
    .select("id, shop_id, starts_at, status, clients(name, phone), shops(name)")
    .eq("id", appointmentId)
    .single();
  if (error || !data) throw new Error(`appointment not found: ${appointmentId}`);
  const d = data as unknown as {
    id: string;
    shop_id: string;
    starts_at: string;
    status: string;
    clients: { name: string; phone: string } | null;
    shops: { name: string } | null;
  };
  return {
    id: d.id,
    shop_id: d.shop_id,
    starts_at: d.starts_at,
    status: d.status,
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

function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 10) return null;
  return digits.length <= 11 ? `55${digits}` : digits;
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
    const phone = normalizePhone(apt.client.phone);
    if (!phone) return { skipped: "invalid_phone" as const };
    const text = `Olá ${apt.client.name}! Obrigado por escolher a ${apt.shop?.name ?? "nossa empresa"}. Como foi sua experiência? Responda de 1 a 5 ⭐`;
    const result = await evo.sendTextForShop(apt.shop_id, phone, text);
    if (result.sent) {
      await supabaseAdmin
        .from("appointments")
        .update({ survey_sent_at: new Date().toISOString() })
        .eq("id", apt.id);
    }
    return result;
  });
