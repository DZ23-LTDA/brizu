/**
 * Server functions para gerenciar inscrições de Web Push e disparar notificações.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { formatDateTimeLocal } from "@/lib/datetime";

const SubscribeSchema = z.object({
  endpoint: z.string().url().max(1024),
  p256dh: z.string().min(1).max(256),
  auth: z.string().min(1).max(256),
  userAgent: z.string().max(512).optional(),
  shopId: z.string().uuid().optional(),
});

/** Registra/atualiza a inscrição de push do dispositivo atual. */
export const subscribePushFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SubscribeSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // Se shopId vier, valida membership.
    if (data.shopId) {
      const { data: isMember } = await supabase.rpc("is_shop_member", {
        _shop_id: data.shopId,
        _user_id: userId,
      });
      if (!isMember) {
        return { ok: false as const, error: "forbidden" };
      }
    }

    const { error } = await supabase.from("push_subscriptions").upsert(
      {
        user_id: userId,
        shop_id: data.shopId ?? null,
        endpoint: data.endpoint,
        p256dh: data.p256dh,
        auth: data.auth,
        user_agent: data.userAgent ?? null,
        last_seen_at: new Date().toISOString(),
        failure_count: 0,
      },
      { onConflict: "endpoint" },
    );
    if (error) return { ok: false as const, error: error.message };
    return { ok: true as const };
  });

const UnsubscribeSchema = z.object({ endpoint: z.string().url().max(1024) });

export const unsubscribePushFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => UnsubscribeSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { error } = await supabase
      .from("push_subscriptions")
      .delete()
      .eq("endpoint", data.endpoint)
      .eq("user_id", userId);
    if (error) return { ok: false as const, error: error.message };
    return { ok: true as const };
  });

const NotifyAppointmentSchema = z.object({
  shopId: z.string().uuid(),
  appointmentId: z.string().uuid(),
  kind: z.enum(["created", "cancelled", "rescheduled"]),
});

/**
 * Dispara push para os membros da loja após criar/remarcar/cancelar agendamento.
 *
 * Segurança: o caller precisa ser membro da loja OU o cliente dono do próprio
 * agendamento. O conteúdo da notificação é montado a partir do registro real no
 * banco (nunca de strings enviadas pelo cliente), evitando injeção de texto
 * arbitrário em notificações de lojas de terceiros.
 */
export const notifyAppointmentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => NotifyAppointmentSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // 1) Agendamento precisa existir na loja informada e ser visível ao caller (RLS).
    const { data: appointment } = await supabase
      .from("appointments")
      .select(
        "id, shop_id, starts_at, client:clients(name, auth_user_id, user_id), service:services(name)",
      )
      .eq("id", data.appointmentId)
      .eq("shop_id", data.shopId)
      .maybeSingle();

    if (!appointment) return { ok: false as const, error: "forbidden" };

    // 2) Autorização: membro da loja ou dono do agendamento.
    const { data: isMember } = await supabase.rpc("is_shop_member", {
      _shop_id: data.shopId,
      _user_id: userId,
    });

    const client =
      (
        appointment as {
          client?: {
            name?: string | null;
            auth_user_id?: string | null;
            user_id?: string | null;
          } | null;
        }
      ).client ?? null;
    const isOwner = client?.auth_user_id === userId || client?.user_id === userId;

    if (!isMember && !isOwner) {
      return { ok: false as const, error: "forbidden" };
    }

    const service = (appointment as { service?: { name?: string | null } | null }).service ?? null;
    const startsAt = (appointment as { starts_at?: string | null }).starts_at ?? null;

    const { sendPushToShop } = await import("./push.server");
    const titles: Record<typeof data.kind, string> = {
      created: "🗓️ Novo agendamento",
      cancelled: "❌ Agendamento cancelado",
      rescheduled: "🔄 Agendamento remarcado",
    };
    const bodyParts = [
      client?.name ?? null,
      service?.name ?? null,
      startsAt ? formatDateTimeLocal(startsAt) : null,
    ].filter(Boolean);

    await sendPushToShop(data.shopId, {
      title: titles[data.kind],
      body: bodyParts.join(" • "),
      tag: `appt-${data.appointmentId}`,
      url: `/admin/agenda`,
      data: { appointmentId: data.appointmentId, kind: data.kind },
    });
    return { ok: true as const };
  });

const NotifyMessageSchema = z.object({
  shopId: z.string().uuid(),
  fromName: z.string().max(120).optional(),
  preview: z.string().max(240).optional(),
  conversationId: z.string().uuid().optional(),
  humanHandoff: z.boolean().optional(),
});

export const notifyWhatsappFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => NotifyMessageSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: isMember } = await supabase.rpc("is_shop_member", {
      _shop_id: data.shopId,
      _user_id: userId,
    });
    if (!isMember) return { ok: false as const, error: "forbidden" };

    const { sendPushToShop } = await import("./push.server");
    await sendPushToShop(data.shopId, {
      title: data.humanHandoff
        ? "🙋 Cliente pediu atendimento humano"
        : `💬 ${data.fromName ?? "Nova mensagem"}`,
      body: data.preview ?? "",
      tag: data.conversationId ? `wa-${data.conversationId}` : "wa-msg",
      url: data.conversationId ? `/admin/whatsapp?c=${data.conversationId}` : "/admin/whatsapp",
      requireInteraction: data.humanHandoff === true,
    });
    return { ok: true as const };
  });
