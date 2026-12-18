import { createSofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { fichaPeloWhatsApp } from "@/lib/atendimento/ficha-pelo-whatsapp.server";
import { ehPedidoDeSair } from "@/lib/atendimento/pedido-de-sair";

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
  // o remetente fica como veio, com o DDI: nada de 55 posto por tamanho, que
  // inventava um número do Brasil para estrangeiro (F23, 20261124002390)
  const phone = phoneRaw;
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

  // Link client: a ficha do remetente pela regra única do banco (F23,
  // 20261124002390: só 55 + número do Brasil; nada se ambíguo com ficha
  // estrangeira; o motivo de não achar fica registrado sem o número)
  const { ficha: client } = await fichaPeloWhatsApp(shopId, phoneRaw);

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

  // SAIR (F27-9). Se a gravação falhar, o erro sobe: a Meta reentrega e o
  // pedido não se perde
  if (!payload.media_type && ehPedidoDeSair(payload.body)) {
    const { registrarSaida, responderSaida } =
      await import("@/lib/atendimento/sair-das-ofertas.server");
    const saida = await registrarSaida(shopId, phoneRaw);
    await responderSaida({
      shopId,
      phone,
      conversationId: conv.id,
      mensagemId: payload.external_id,
      saida,
    });
  }

  tracer.emit("whatsapp_inbound_processed", { shopId, phone, externalId: payload.external_id });

  return { ok: true };
}
