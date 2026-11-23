// Handoff IA ⇄ humano para a Inbox WhatsApp
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

const IdSchema = z.object({ conversationId: z.string().uuid() });

export const assumeConversation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => IdSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("assume_conversation", {
      _conversation_id: data.conversationId,
    });
    if (error) throw error;
    return { ok: true };
  });

export const releaseConversation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => IdSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("release_conversation", {
      _conversation_id: data.conversationId,
    });
    if (error) throw error;
    return { ok: true };
  });
