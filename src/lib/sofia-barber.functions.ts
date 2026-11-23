// Server functions para controlar a Sofia Barber (auto-reply IA).
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { TypedSupabase } from "@/lib/platform-auth.server";

const ToggleInput = z.object({
  shop_id: z.string().uuid(),
  enabled: z.boolean(),
});

export async function assertShopOwner(
  supabase: TypedSupabase,
  shopId: string,
  userId: string,
): Promise<void> {
  const { data, error } = await supabase.rpc("is_shop_owner", {
    _shop_id: shopId,
    _user_id: userId,
  });
  if (error) throw new Error("sofia_authorization_unavailable");
  if (data !== true) throw new Error("forbidden: shop owner or admin required");
}

export function assertAutoReplyPersistence(
  result: {
    data: { id?: string; ai_auto_reply_enabled?: boolean } | null;
    error: { message: string } | null;
  },
  shopId: string,
  expected: boolean,
): void {
  if (result.error) throw new Error("sofia_auto_reply_update_failed");
  if (!result.data || result.data.id !== shopId || result.data.ai_auto_reply_enabled !== expected) {
    throw new Error("sofia_auto_reply_persistence_unconfirmed");
  }
}

export const setShopAiAutoReply = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ToggleInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    await assertShopOwner(supabase, data.shop_id, context.userId);
    const result = await supabase
      .from("shops")
      .update({ ai_auto_reply_enabled: data.enabled } as never)
      .eq("id", data.shop_id)
      .select("id, ai_auto_reply_enabled")
      .maybeSingle();
    assertAutoReplyPersistence(result, data.shop_id, data.enabled);
    return { ok: true };
  });

const PauseInput = z.object({
  conversation_id: z.string().uuid(),
  minutes: z
    .number()
    .int()
    .min(0)
    .max(60 * 24 * 7), // 0 = retomar
});

export const pauseConversationAi = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => PauseInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const until =
      data.minutes === 0 ? null : new Date(Date.now() + data.minutes * 60_000).toISOString();
    const { error } = await supabase
      .from("whatsapp_conversations")
      .update({ ai_paused_until: until } as never)
      .eq("id", data.conversation_id);
    if (error) throw new Error(error.message);
    return { ok: true, paused_until: until };
  });

const TestInput = z.object({
  conversation_id: z.string().uuid(),
});

const VoiceTestInput = z.object({
  shop_id: z.string().uuid(),
  phone: z.string().min(10).max(20),
  simulate_audio: z.boolean().default(false),
});

// Gera uma resposta de teste manualmente (útil pra validar configuração da IA).
export const testSofiaBarberReply = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => TestInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: conv } = await supabase
      .from("whatsapp_conversations")
      .select("id, shop_id")
      .eq("id", data.conversation_id)
      .maybeSingle();
    if (!conv) throw new Error("conv_not_found");
    const c = conv as { id: string; shop_id: string };

    const { data: member } = await supabase
      .from("shop_members")
      .select("user_id")
      .eq("shop_id", c.shop_id)
      .eq("user_id", userId)
      .maybeSingle();
    if (!member) throw new Error("forbidden");

    const { sofiaBarberReply } = await import("./sofia-barber.server");
    return sofiaBarberReply(c.shop_id, c.id);
  });

export const sendSofiaWhatsAppVoiceTest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => VoiceTestInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: member } = await supabase
      .from("shop_members")
      .select("user_id")
      .eq("shop_id", data.shop_id)
      .eq("user_id", userId)
      .maybeSingle();
    if (!member) throw new Error("forbidden");

    const phone = data.phone.replace(/\D/g, "");
    if (phone.length < 10) throw new Error("Número de WhatsApp inválido");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: conv, error: convErr } = await supabaseAdmin
      .from("whatsapp_conversations")
      .upsert(
        {
          shop_id: data.shop_id,
          phone,
          contact_name: "Teste Sofia",
          last_message_preview: "Quero cortar cabelo amanhã às 15h com Leandro",
          last_message_at: new Date().toISOString(),
        },
        { onConflict: "shop_id,phone" },
      )
      .select("id, shop_id")
      .single();
    if (convErr || !conv) throw new Error(convErr?.message ?? "conversation_failed");

    const body = `${data.simulate_audio ? "🎙️ " : ""}Quero cortar cabelo amanhã às 15h com Leandro`;
    await supabaseAdmin.from("whatsapp_messages").insert({
      conversation_id: conv.id,
      shop_id: data.shop_id,
      direction: "inbound",
      body,
      media_type: data.simulate_audio ? "audio" : null,
      status: "delivered",
    });

    const { sofiaBarberReply } = await import("./sofia-barber.server");
    return sofiaBarberReply(data.shop_id, conv.id);
  });
