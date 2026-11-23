// WhatsApp Inbox server functions — send + reply via DZ23 Connect hub
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

const SendSchema = z.object({
  conversationId: z.string().uuid(),
  clientRequestId: z.string().uuid(),
  body: z.string().min(1).max(4000),
  templateId: z.string().uuid().optional(),
});

/**
 * Envio por WhatsApp não tinha nenhum freio, embora o limitador exista e seja
 * usado em OTP, Sofia e todos os webhooks. Uma conta de recepção comprometida
 * podia rodar um laço: queima a cota da Evolution/Meta, enche o bucket de mídia
 * e derruba o número da loja por spam. Limita por usuário e por loja; falha do
 * limitador fecha a porta, porque aqui o custo de deixar passar é externo
 * (cota e reputação do número).
 */
async function assertSendAllowed(userId: string, shopId: string): Promise<void> {
  try {
    const { checkRateLimit } = await import("@/lib/rate-limit.server");
    const [byUser, byShop] = await Promise.all([
      checkRateLimit(`wa:send:user:${userId}`, 60, 60),
      checkRateLimit(`wa:send:shop:${shopId}`, 240, 60),
    ]);
    if (!byUser.allowed || !byShop.allowed) {
      throw new Error("Muitas mensagens em sequência. Aguarde um instante.");
    }
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("Muitas mensagens")) throw e;
    throw new Error("Não foi possível validar o limite de envio. Tente novamente.");
  }
}

export const sendWhatsAppReply = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => SendSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // 1. Load conversation + verify access (RLS does the heavy lifting).
    const { data: conv, error: convErr } = await supabase
      .from("whatsapp_conversations")
      .select("id, shop_id")
      .eq("id", data.conversationId)
      .maybeSingle();
    if (convErr || !conv) throw new Error("Conversa não encontrada");

    await assertSendAllowed(userId, conv.shop_id);

    // 2. Persist message + domain event + outbox atomically. The request only
    // confirms QUEUED; the worker changes it to sent after a provider receipt.
    // `clientRequestId` makes a network replay idempotent.
    const { error: queueError } = await supabase.rpc(
      "enqueue_whatsapp_reply" as never,
      {
        _conversation_id: conv.id,
        _message_id: data.clientRequestId,
        _body: data.body,
        _template_id: data.templateId ?? null,
      } as never,
    );
    if (queueError) throw new Error(queueError.message);

    const { data: message, error: messageError } = await supabase
      .from("whatsapp_messages")
      .select(
        "id, conversation_id, shop_id, direction, body, template_id, status, external_id, error, sent_by, created_at",
      )
      .eq("id", data.clientRequestId)
      .eq("conversation_id", conv.id)
      .eq("shop_id", conv.shop_id)
      .single();
    if (messageError) throw new Error(messageError.message);

    return { message, ok: true as const, queued: true as const, error: null };
  });

export const markConversationRead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => z.object({ conversationId: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const { data: conversation, error: conversationError } = await context.supabase
      .from("whatsapp_conversations")
      .select("shop_id")
      .eq("id", data.conversationId)
      .maybeSingle();
    if (conversationError || !conversation) throw new Error("Conversa não encontrada");
    const { data: staff, error: staffError } = await context.supabase.rpc("is_shop_staff", {
      _shop_id: conversation.shop_id,
      _user_id: context.userId,
    });
    if (staffError || staff !== true) throw new Error("Sem permissão para operar esta conversa");

    const { error } = await context.supabase
      .from("whatsapp_conversations")
      .update({ unread_count: 0 })
      .eq("id", data.conversationId)
      .eq("shop_id", conversation.shop_id);
    if (error) throw error;
    return { ok: true };
  });
