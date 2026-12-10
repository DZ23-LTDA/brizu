// Server function: envio de mídia/áudio pelo WhatsApp via Evolution + Storage.
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { whatsappMediaRetentionMetadata } from "@/lib/whatsapp-media-retention";
import {
  createProviderHandoffUrl,
  createWhatsAppStorageReference,
} from "@/lib/whatsapp-media-reference";
import {
  assertWhatsAppMediaContent,
  decodeWhatsAppMediaBase64,
  WHATSAPP_MEDIA_MIME_TYPES,
} from "@/lib/whatsapp-media-content";
import { conversaDaLoja } from "@/lib/whatsapp-conversa-da-loja";

// ~10 MB de base64 ≈ ~7.5 MB binário. Limita custo/abuso de storage.
const MAX_BASE64_LEN = 10_485_760;
const MAX_BINARY_BYTES = 8_000_000;
const MediaSchema = z.object({
  conversationId: z.string().uuid(),
  // a loja que a tela está operando (a conversa tem de ser dela)
  shopId: z.string().uuid(),
  fileName: z.string().min(1).max(200),
  mimeType: z.enum(WHATSAPP_MEDIA_MIME_TYPES),
  // base64 (sem prefixo data:)
  dataBase64: z.string().min(10).max(MAX_BASE64_LEN),
  caption: z.string().max(1024).optional(),
  // image | video | document | audio
  kind: z.enum(["image", "video", "document", "audio"]),
});

function classifyMediatype(mime: string): "image" | "video" | "document" {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  return "document";
}

export const sendWhatsAppMedia = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => MediaSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // a conversa é da loja da tela e quem envia é da equipe dela: daqui em
    // diante o upload e o envio usam a chave de serviço
    const conv = await conversaDaLoja<{
      id: string;
      shop_id: string;
      phone: string;
      pipeline_status: string | null;
      assigned_to: string | null;
    }>(
      supabase,
      userId,
      data.conversationId,
      data.shopId,
      "id, shop_id, phone, pipeline_status, assigned_to",
    );
    // Mesma regra do texto (enqueue_whatsapp_reply): só quem ASSUMIU a conversa
    // envia. Sem isto, uma mídia cujo envio começou antes de outra pessoa
    // assumir (ou de a conversa voltar para a Sofia) saía mesmo assim.
    if (conv.pipeline_status !== "human_active" || conv.assigned_to !== userId) {
      throw new Error("Assuma a conversa para enviar arquivos.");
    }

    /*
     * Mesmo motivo do sendWhatsAppReply, agravado: cada chamada aceita até
     * ~8 MB e grava no Storage. Sem freio, um laço enche o bucket
     * `whatsapp-media` além de queimar a cota do provedor. Limite mais apertado
     * que o de texto, porque o custo por chamada é maior.
     */
    try {
      const { checkRateLimit } = await import("@/lib/rate-limit.server");
      const [byUser, byShop] = await Promise.all([
        checkRateLimit(`wa:media:user:${userId}`, 15, 60),
        checkRateLimit(`wa:media:shop:${conv.shop_id}`, 60, 60),
      ]);
      if (!byUser.allowed || !byShop.allowed) {
        throw new Error("rate_limited");
      }
    } catch {
      throw new Error("Muitos envios de mídia em sequência. Aguarde um instante.");
    }

    // Upload no Storage (privado) — retry com backoff em falhas transitórias
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const ts = Date.now();
    const safeName = data.fileName.replace(/[^\w.-]/g, "_");
    const path = `${conv.shop_id}/${conv.id}/${ts}-${safeName}`;
    const buffer = decodeWhatsAppMediaBase64(data.dataBase64);
    if (buffer.length > MAX_BINARY_BYTES) {
      throw new Error(`file_too_large: ${buffer.length} > ${MAX_BINARY_BYTES}`);
    }
    assertWhatsAppMediaContent({
      bytes: buffer,
      mimeType: data.mimeType,
      kind: data.kind,
    });

    let upErrMsg: string | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const { error } = await supabaseAdmin.storage.from("whatsapp-media").upload(path, buffer, {
        contentType: data.mimeType,
        upsert: false,
        metadata: whatsappMediaRetentionMetadata(data.kind),
      });
      if (!error) {
        upErrMsg = null;
        break;
      }
      upErrMsg = error.message;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
    }
    if (upErrMsg) {
      await supabase.from("whatsapp_message_logs").insert({
        shop_id: conv.shop_id,
        conversation_id: conv.id,
        kind: "upload_failed",
        level: "error",
        source: "server_fn",
        payload: { path, mime: data.mimeType, size: buffer.length },
        error: upErrMsg,
      });
      throw new Error(`upload_failed: ${upErrMsg}`);
    }

    // Persist an opaque identity, never a bearer URL. The URL is created only
    // for this immediate, shop-authorized Evolution handoff below.
    const mediaReference = createWhatsAppStorageReference({ shopId: conv.shop_id, path });
    const providerUrl = await createProviderHandoffUrl({
      value: mediaReference,
      authorizedShopId: conv.shop_id,
      storage: supabaseAdmin.storage,
    });

    // A posse é conferida de novo logo antes do provedor: o upload leva segundos
    // e, nesse meio, outra pessoa pode ter assumido (ou a conversa voltou para a
    // Sofia). Estreita a janela; a garantia atômica, como a do texto
    // (enqueue_whatsapp_reply com FOR UPDATE), pede uma fila de saída para mídia.
    const { data: agora, error: erroPosse } = await supabase
      .from("whatsapp_conversations")
      .select("pipeline_status, assigned_to")
      .eq("id", conv.id)
      .eq("shop_id", conv.shop_id)
      .maybeSingle();
    const perdeuAPosse =
      !erroPosse &&
      (!agora || agora.pipeline_status !== "human_active" || agora.assigned_to !== userId);
    if (erroPosse || perdeuAPosse) {
      // o arquivo já subiu e não vai ser enviado: não fica órfão no bucket
      // (melhor esforço; a faxina do Storage cobre a falha desta remoção)
      await supabaseAdmin.storage
        .from("whatsapp-media")
        .remove([path])
        .catch(() => undefined);
      // falha passageira não é "perdeu a posse": a pessoa tenta de novo
      throw new Error(
        perdeuAPosse
          ? "Assuma a conversa para enviar arquivos."
          : "Não foi possível conferir a conversa agora. Tente de novo.",
      );
    }

    // Envia via Evolution (já tem retry interno)
    let sendError: string | null = null;
    try {
      const { sendMediaForShop, sendAudioForShop } = await import("./evolution.server");
      if (data.kind === "audio") {
        const res = await sendAudioForShop(conv.shop_id, conv.phone, providerUrl);
        if (!res.sent) sendError = res.skipped ?? "unknown_error";
      } else {
        const res = await sendMediaForShop(conv.shop_id, conv.phone, {
          mediatype: classifyMediatype(data.mimeType),
          media: providerUrl,
          fileName: data.fileName,
          mimetype: data.mimeType,
          caption: data.caption,
        });
        if (!res.sent) sendError = res.skipped ?? "unknown_error";
      }
    } catch (e) {
      sendError = e instanceof Error ? e.message : String(e);
    }

    const { data: msg, error: msgErr } = await supabase
      .from("whatsapp_messages")
      .insert({
        conversation_id: conv.id,
        shop_id: conv.shop_id,
        direction: "outbound",
        body: data.caption ?? null,
        media_type: data.kind,
        media_url: mediaReference,
        status: sendError ? "failed" : "sent",
        error: sendError,
        sent_by: userId,
      })
      .select()
      .single();
    if (msgErr) throw msgErr;

    await supabase.from("whatsapp_message_logs").insert({
      shop_id: conv.shop_id,
      conversation_id: conv.id,
      message_id: msg.id,
      kind: `send_${data.kind}`,
      level: sendError ? "error" : "info",
      source: "server_fn",
      payload: {
        mime: data.mimeType,
        fileName: data.fileName,
        size: buffer.length,
        media_reference: mediaReference,
      },
      error: sendError,
    });

    return { message: msg, ok: !sendError, error: sendError, mediaReference };
  });
