import { MARCA } from "@/lib/marca";
import { logger } from "@/lib/logger";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";
/**
 * Web Push server-side helper (server-only).
 *
 * Usa `web-push` com chaves VAPID guardadas em env vars do backend.
 * NUNCA importe este arquivo em código que vai pro client.
 */
import webpush from "web-push";

let configured = false;

function ensureConfigured(): boolean {
  if (configured) return true;
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || `mailto:${MARCA.emailContato}`;
  if (!publicKey || !privateKey) {
    logger.warn("[push] VAPID keys ausentes — push desativado");
    return false;
  }
  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    configured = true;
    return true;
  } catch {
    logger.error("[push] falha ao configurar VAPID", new Error("vapid_configuration_failed"));
    return false;
  }
}

export interface PushPayload {
  title: string;
  body?: string;
  url?: string;
  icon?: string;
  badge?: string;
  tag?: string;
  image?: string;
  data?: Record<string, unknown>;
  requireInteraction?: boolean;
}

export interface PushSubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * Envia para uma lista de inscrições. Remove inscrições inválidas (404/410).
 */
export async function sendPushBatch(
  subs: PushSubscriptionRow[],
  payload: PushPayload,
): Promise<{ sent: number; failed: number; removed: string[] }> {
  if (!ensureConfigured() || subs.length === 0) {
    return { sent: 0, failed: 0, removed: [] };
  }
  const body = JSON.stringify(payload);
  const removed: string[] = [];
  let sent = 0;
  let failed = 0;

  await Promise.all(
    subs.map(async (s) => {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          body,
          { TTL: 60 * 60 * 24 },
        );
        sent++;
      } catch (err: unknown) {
        const status = (err as { statusCode?: number } | null)?.statusCode;
        if (status === 404 || status === 410) {
          removed.push(s.id);
        } else {
          failed++;
          logger.error("[push] envio falhou", { status });
        }
      }
    }),
  );

  return { sent, failed, removed };
}

/** O push está configurado neste ambiente? Sem VAPID nada sai. */
export function isPushConfigured(): boolean {
  return ensureConfigured();
}

export interface PushDeliveryResult {
  /** VAPID configurado. Se false, nada foi nem poderia ser enviado. */
  configured: boolean;
  /** Inscrições encontradas para os destinatários. Zero = ninguém para notificar. */
  subscriptions: number;
  sent: number;
  failed: number;
}

/**
 * Envia push para todos os dispositivos de um usuário.
 * Usa supabaseAdmin (bypass RLS) — pressupõe que o caller já validou autorização.
 *
 * Devolve o resultado em vez de `void` porque quem chama precisa distinguir três
 * situações que antes eram indistinguíveis: push desligado no ambiente, usuário
 * sem nenhuma inscrição, e envio que falhou. O consumidor do outbox usa isso
 * para não marcar como entregue o que não saiu.
 */
export async function sendPushToUser(
  userId: string,
  payload: PushPayload,
): Promise<PushDeliveryResult> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  if (!ensureConfigured()) return { configured: false, subscriptions: 0, sent: 0, failed: 0 };

  const { data, error } = await supabaseAdmin
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .eq("user_id", userId);
  if (error || !data) throw new Error("push_subscriptions_read_failed");
  if (data.length === 0) {
    return { configured: true, subscriptions: 0, sent: 0, failed: 0 };
  }
  const result = await sendPushBatch(data as PushSubscriptionRow[], payload);
  if (result.failed > 0) throw new OutboxDeliveryUncertainError("push_delivery_partial_or_unknown");
  if (result.removed.length > 0) {
    try {
      const receipt = await supabaseAdmin
        .from("push_subscriptions")
        .delete()
        .in("id", result.removed);
      if (receipt.error) throw new OutboxDeliveryUncertainError("push_subscription_cleanup_failed");
    } catch {
      throw new OutboxDeliveryUncertainError("push_subscription_cleanup_failed");
    }
  }
  return {
    configured: true,
    subscriptions: data.length,
    sent: result.sent,
    failed: result.failed,
  };
}

/**
 * Envia push para todos os membros de uma loja (owner + shop_members).
 */
export async function sendPushToShop(shopId: string, payload: PushPayload): Promise<void> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const [{ data: shop }, { data: members }] = await Promise.all([
    supabaseAdmin.from("shops").select("owner_id").eq("id", shopId).maybeSingle(),
    supabaseAdmin.from("shop_members").select("user_id").eq("shop_id", shopId),
  ]);
  const userIds = new Set<string>();
  if (shop && (shop as { owner_id?: string }).owner_id) {
    userIds.add((shop as { owner_id: string }).owner_id);
  }
  for (const m of (members ?? []) as Array<{ user_id: string }>) {
    userIds.add(m.user_id);
  }
  if (userIds.size === 0) return;
  const { data: subs } = await supabaseAdmin
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .in("user_id", Array.from(userIds));
  if (!subs || subs.length === 0) return;
  const result = await sendPushBatch(subs as PushSubscriptionRow[], payload);
  if (result.removed.length > 0) {
    await supabaseAdmin.from("push_subscriptions").delete().in("id", result.removed);
  }
}
