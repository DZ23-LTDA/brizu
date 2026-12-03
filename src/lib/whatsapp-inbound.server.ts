import { createSofiaTracer } from "@/lib/sofia-trace.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

export async function processWhatsAppInbound(payload: {
  from: string;
  to: string;
  contact_name?: string | null;
  body?: string | null;
  media_url?: string | null;
  media_type?: string | null;
  external_id: string;
}) {
  const tracer = createSofiaTracer({ context: "whatsapp_inbound_processor" });

  const phoneRaw = payload.from.replace(/\D/g, "");
  const phone = phoneRaw.length <= 11 ? `55${phoneRaw}` : phoneRaw;
  const toDigits = payload.to.replace(/\D/g, "");

  // Resolve shop exclusively by phone/instance to ensure isolation
  const { data: shops } = await supabaseAdmin
    .from("shops")
    .select("id, phone")
    .not("phone", "is", null)
    .eq("whatsapp_status", "connected");

  const shop = (shops ?? []).find((s) =>
    (s.phone ?? "").replace(/\D/g, "").endsWith(toDigits.slice(-10)),
  );

  if (!shop) {
    tracer.emit("whatsapp_inbound_failed", { reason: "shop_not_found", recipient: toDigits });
    return { error: "shop_not_found", ok: false };
  }
  const shopId = shop.id;

  // Link client
  const { data: client } = await supabaseAdmin
    .from("clients")
    .select("id, name")
    .eq("shop_id", shopId)
    .eq("phone", phone)
    .maybeSingle();

  // Idempotent conversation upsert
  const { data: conv, error: convErr } = await supabaseAdmin
    .from("whatsapp_conversations")
    .upsert(
      {
        shop_id: shopId,
        phone,
        client_id: client?.id ?? null,
        contact_name: payload.contact_name ?? client?.name ?? phone,
        status: "open",
      },
      { onConflict: "shop_id, phone" },
    )
    .select("id")
    .single();

  if (convErr || !conv) {
    tracer.emit("whatsapp_inbound_failed", {
      reason: "conversation_failed",
      error: convErr?.message,
    });
    return { error: "conversation_failed", detail: convErr?.message, ok: false };
  }

  // Idempotent message insert using UNIQUE(shop_id, external_id)
  const { error: msgErr } = await supabaseAdmin.from("whatsapp_messages").upsert(
    {
      conversation_id: conv.id,
      shop_id: shopId,
      direction: "inbound",
      body: payload.body ?? null,
      media_url: payload.media_url ?? null,
      media_type: payload.media_type ?? null,
      external_id: payload.external_id,
      status: "delivered",
    },
    { onConflict: "shop_id, external_id" },
  );

  if (msgErr) {
    tracer.emit("whatsapp_inbound_failed", {
      reason: "message_insert_failed",
      error: msgErr.message,
    });
    return { error: msgErr.message, ok: false };
  }

  tracer.emit("whatsapp_inbound_processed", { shopId, phone, externalId: payload.external_id });

  return { ok: true };
}
