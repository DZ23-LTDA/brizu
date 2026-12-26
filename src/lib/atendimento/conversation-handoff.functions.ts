// Handoff IA ⇄ humano para a Inbox WhatsApp
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { conversaDaLoja } from "@/lib/atendimento/whatsapp-conversa-da-loja";

// a loja que a tela está operando: a conversa tem de ser dela e quem chama, da equipe
const IdSchema = z.object({ conversationId: z.string().uuid(), shopId: z.string().uuid() });

export const assumeConversation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => IdSchema.parse(d))
  .handler(async ({ data, context }) => {
    await conversaDaLoja(
      context.supabase,
      context.userId,
      data.conversationId,
      data.shopId,
      "id, shop_id",
    );
    const { error } = await context.supabase.rpc("assume_conversation", {
      _conversation_id: data.conversationId,
    });
    if (error) throw error;
    return { ok: true };
  });

export const releaseConversation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => IdSchema.parse(d))
  .handler(async ({ data, context }) => {
    await conversaDaLoja(
      context.supabase,
      context.userId,
      data.conversationId,
      data.shopId,
      "id, shop_id",
    );
    const { error } = await context.supabase.rpc("release_conversation", {
      _conversation_id: data.conversationId,
    });
    if (error) throw error;
    return { ok: true };
  });
