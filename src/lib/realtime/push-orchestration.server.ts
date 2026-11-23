/**
 * DZ23 Realtime Orchestration — Push Orchestration
 *
 * Device token management: tenant-scoped, user-scoped, platform-scoped.
 * Push notifications are dispatched via the outbox "push" channel handler.
 *
 * No PII in notification body — only appointment_id + event_type.
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logEvent, metricCounter, METRICS } from "./observability.server";

// ─── Device Token Registration ──────────────────────────────────────────────

export interface RegisterDeviceTokenInput {
  tenantId: string;
  userId: string;
  token: string;
  platform: "web" | "android" | "ios";
}

/**
 * Register or update a device token for push notifications.
 * Idempotent: if token already exists, just reactivates it.
 */
export async function registerDeviceToken(input: RegisterDeviceTokenInput): Promise<void> {
  const { error } = await supabaseAdmin.from("device_tokens").upsert(
    {
      tenant_id: input.tenantId,
      user_id: input.userId,
      token: input.token,
      platform: input.platform,
      is_active: true,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "tenant_id,user_id,token" },
  );

  if (error) {
    logEvent("device_token_register_error", {
      user_id: input.userId,
      platform: input.platform,
      error: error.message,
    });
    return;
  }

  logEvent("device_token_registered", {
    user_id: input.userId,
    platform: input.platform,
    tenant_id: input.tenantId,
  });
}

/**
 * Deactivate a device token (e.g., user logged out, app uninstalled).
 */
export async function unregisterDeviceToken(token: string, userId: string): Promise<void> {
  await supabaseAdmin
    .from("device_tokens")
    .update({ is_active: false, updated_at: new Date().toISOString() })
    .eq("token", token)
    .eq("user_id", userId);
}

// ─── Push Notification Dispatch ──────────────────────────────────────────────

export interface PushNotificationPayload {
  title: string;
  body: string;
  data?: Record<string, string>;
  platform: "web" | "android" | "ios";
}

/**
 * Build a privacy-safe push notification payload from an outbox event.
 * Does NOT include PII — only appointment_id + generic event info.
 */
export function buildPushPayload(
  eventType: string,
  appointmentId: string,
): PushNotificationPayload | null {
  const messages: Record<string, { title: string; body: string }> = {
    APPOINTMENT_CREATED: {
      title: "Agendamento criado",
      body: "Seu agendamento foi confirmado.",
    },
    APPOINTMENT_CONFIRMED: {
      title: "Agendamento confirmado",
      body: "Seu horário foi confirmado.",
    },
    APPOINTMENT_STATUS_CHANGED: {
      title: "Agendamento atualizado",
      body: "O status do seu agendamento mudou.",
    },
    APPOINTMENT_CANCELLED: {
      title: "Agendamento cancelado",
      body: "Seu agendamento foi cancelado.",
    },
    APPOINTMENT_RESCHEDULED: {
      title: "Agendamento remarcado",
      body: "Seu horário foi alterado.",
    },
    PAYMENT_CONFIRMED: {
      title: "Pagamento confirmado",
      body: "Seu pagamento foi confirmado.",
    },
    PAYMENT_FAILED: {
      title: "Falha no pagamento",
      body: "Não foi possível processar o pagamento.",
    },
  };

  const msg = messages[eventType];
  if (!msg) return null;

  return {
    ...msg,
    data: { appointment_id: appointmentId, event_type: eventType },
    platform: "web", // Platform will be set per-token by the handler
  };
}

/**
 * Dispatch a push notification to all active device tokens for a user.
 * Called by the outbox "push" channel handler.
 */
/**
 * Envia push NATIVO (FCM/APNs) para os tokens de aparelho de um usuário.
 *
 * NÃO IMPLEMENTADO — e por isso lança em vez de logar.
 *
 * A versão anterior percorria os tokens, chamava `logEvent("push_notification_
 * dispatched")` e incrementava `METRICS.PUSH_DISPATCHED` com o comentário
 * "In production: route to FCM (Android), APNS (iOS), or Web Push / For now:
 * log the dispatch". Ou seja: contava entrega que não aconteceu, e quem
 * chamasse receberia um número de "despachados" maior que zero.
 *
 * Falta a metade do servidor: credencial do Firebase (FCM) e certificado/chave
 * da Apple (APNs), mais o código de envio. Enquanto isso não existir, qualquer
 * caminho que chegue aqui precisa falhar alto — o consumidor do outbox trata
 * exceção com retry e dead-letter, que é visível.
 *
 * O push que FUNCIONA hoje é o Web Push, em `src/lib/push.server.ts`
 * (`sendPushToUser`), sobre `push_subscriptions`. É ele que o handler do canal
 * `push` do outbox usa.
 */
export async function dispatchPushToUser(
  userId: string,
  payload: PushNotificationPayload,
): Promise<number> {
  void userId;
  void payload;
  throw new Error(
    "push_nativo_nao_implementado: falta credencial FCM/APNs e o codigo de envio. " +
      "Web Push funciona via sendPushToUser em push.server.ts.",
  );
}

// ─── Health: Active Token Count ─────────────────────────────────────────────

/**
 * Get count of active device tokens (for health/observability).
 */
export async function getActiveTokenCount(): Promise<number> {
  const { count } = await supabaseAdmin
    .from("device_tokens")
    .select("*", { count: "exact", head: true })
    .eq("is_active", true);

  return count ?? 0;
}
