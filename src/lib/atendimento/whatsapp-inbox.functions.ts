// WhatsApp Inbox server functions — send + reply via DZ23 Connect hub
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { LINK_QUE_NAO_VALE, temLinkEscondido } from "@/lib/atendimento/aviso-de-envio";
import { idDoReenvio } from "@/lib/atendimento/id-do-reenvio";
import {
  conversaDaLoja,
  RECUSA_CONFERENCIA,
  RECUSA_OUTRA_LOJA,
} from "@/lib/atendimento/whatsapp-conversa-da-loja";

const SendSchema = z
  .object({
    conversationId: z.string().uuid(),
    // a loja que a tela está operando (a conversa tem de ser dela)
    shopId: z.string().uuid(),
    clientRequestId: z.string().uuid(),
    // "Tentar novamente": a mensagem que não saiu
    reenvioDe: z.string().uuid().optional(),
    body: z.string().min(1).max(4000),
    templateId: z.string().uuid().optional(),
  })
  // o reenvio tem um id só para a equipe toda: é ele que impede o envio repetido
  .refine((d) => !d.reenvioDe || d.clientRequestId === idDoReenvio(d.reenvioDe));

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
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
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
  .validator((data: unknown) => SendSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // 1. A conversa é da loja da tela e quem envia é da equipe dela (além do RLS).
    const conv = await conversaDaLoja<{ id: string; shop_id: string }>(
      supabase,
      userId,
      data.conversationId,
      data.shopId,
      "id, shop_id",
    );

    await assertSendAllowed(userId, conv.shop_id);

    // O código do link não fica na mensagem: o texto inteiro vem do servidor, e só com o link valendo
    // agora. Escondido numa mensagem nova (texto copiado da conversa), não há o que recuperar.
    let corpo = data.body;
    if (temLinkEscondido(corpo)) {
      const { textoComLinkQueAbre } = await import("@/lib/atendimento/reenvio-com-link.server");
      const inteiro =
        data.reenvioDe &&
        (await textoComLinkQueAbre({
          mensagemId: data.reenvioDe,
          conversaId: conv.id,
          shopId: conv.shop_id,
        }));
      if (!inteiro) throw new Error(LINK_QUE_NAO_VALE);
      corpo = inteiro;
    }

    // 2. Persist message + domain event + outbox atomically. The request only
    // confirms QUEUED; the worker changes it to sent after a provider receipt.
    // `clientRequestId` makes a network replay idempotent.
    const { error: queueError } = await supabase.rpc("enqueue_whatsapp_reply", {
      _conversation_id: conv.id,
      _message_id: data.clientRequestId,
      _body: corpo,
      _template_id: data.templateId ?? null,
    } as never);
    if (queueError) {
      // o id do reenvio é o mesmo para a equipe toda (id-do-reenvio.ts)
      if (queueError.code === "23505") {
        const { data: reenviada } = await supabase
          .from("whatsapp_messages")
          .select("sent_by")
          .eq("id", data.clientRequestId)
          .eq("conversation_id", conv.id)
          .eq("shop_id", conv.shop_id)
          .maybeSingle();
        throw new Error(
          reenviada?.sent_by && reenviada.sent_by !== userId
            ? "Esta mensagem já foi reenviada por outra pessoa da equipe."
            : "Esta mensagem já foi reenviada.",
        );
      }
      throw new Error(queueError.message);
    }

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

/** Se o link do horário da mensagem que não saiu ainda abre: a tela só oferece o reenvio que pode sair. */
export const linkDaMensagemAbre = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) =>
    z
      .object({
        conversationId: z.string().uuid(),
        shopId: z.string().uuid(),
        messageId: z.string().uuid(),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const conversa = await conversaDaLoja<{ id: string; shop_id: string }>(
      context.supabase,
      context.userId,
      data.conversationId,
      data.shopId,
      "id, shop_id",
    );
    const { textoComLinkQueAbre } = await import("@/lib/atendimento/reenvio-com-link.server");
    const texto = await textoComLinkQueAbre({
      mensagemId: data.messageId,
      conversaId: conversa.id,
      shopId: conversa.shop_id,
    });
    return { abre: texto !== null };
  });

/**
 * Zera as não lidas da conversa aberta. `authenticated` só tem SELECT em
 * whatsapp_conversations: grava a chave de serviço, depois de conversaDaLoja conferir a
 * loja e a equipe.
 *
 * A tela diz qual foi a última mensagem que exibiu, e só zera se nada chegou depois:
 * o contador e o horário são lidos ANTES de procurar mensagem mais nova e entram na
 * condição do UPDATE. Mensagem que chega em qualquer ponto do caminho muda o contador
 * (gatilho bump_wa_conversation) e a gravação não casa; a tela recarrega e pede de novo.
 */
export const markConversationRead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) =>
    z
      .object({
        conversationId: z.string().uuid(),
        shopId: z.string().uuid(),
        // a última mensagem que a tela exibiu
        lastMessageId: z.string().uuid(),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const conversa = await conversaDaLoja<{
      id: string;
      shop_id: string;
      unread_count: number;
      last_message_at: string | null;
    }>(
      supabase,
      userId,
      data.conversationId,
      data.shopId,
      "id, shop_id, unread_count, last_message_at",
    );
    if (conversa.unread_count === 0) return { ok: true, lida: true };

    const { data: exibida, error: erroDaExibida } = await supabase
      .from("whatsapp_messages")
      .select("id, created_at")
      .eq("id", data.lastMessageId)
      .eq("conversation_id", conversa.id)
      .eq("shop_id", conversa.shop_id)
      .maybeSingle();
    if (erroDaExibida) throw new Error(RECUSA_CONFERENCIA);
    if (!exibida) throw new Error(RECUSA_OUTRA_LOJA);

    const { data: depois, error: erroDasNovas } = await supabase
      .from("whatsapp_messages")
      .select("id")
      .eq("conversation_id", conversa.id)
      .eq("shop_id", conversa.shop_id)
      .gt("created_at", exibida.created_at)
      .limit(1);
    if (erroDasNovas) throw new Error(RECUSA_CONFERENCIA);
    if (depois.length > 0) return { ok: true, lida: false };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const gravacao = supabaseAdmin
      .from("whatsapp_conversations")
      .update({ unread_count: 0 })
      .eq("id", conversa.id)
      .eq("shop_id", conversa.shop_id)
      .eq("unread_count", conversa.unread_count);
    const { data: gravadas, error } = await (
      conversa.last_message_at === null
        ? gravacao.is("last_message_at", null)
        : gravacao.eq("last_message_at", conversa.last_message_at)
    ).select("id");
    if (error) throw new Error("Não foi possível marcar a conversa como lida.");
    return { ok: true, lida: gravadas.length > 0 };
  });
