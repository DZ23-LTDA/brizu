/**
 * DZ23 Realtime Orchestration — Push Orchestration
 *
 * Device token management: tenant-scoped, user-scoped, platform-scoped.
 * (O envio do push nativo ainda não existe; ver o fim do arquivo.)
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logEvent } from "./observability.server";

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

// ─── Envio do push nativo ───────────────────────────────────────────────────
//
// NÃO EXISTE. Falta a metade do servidor: credencial do Firebase (FCM) e
// chave da Apple (APNs), mais o código de envio. O stub que havia aqui
// (`dispatchPushToUser`, que só lançava erro) e o montador de payload que só
// ele usava foram apagados na correção 12: nada os chamava. O push que funciona
// hoje é o Web Push, em `src/lib/push.server.ts` (`sendPushToUser`), usado pelo
// canal `push` do outbox.
//
// Quando o envio nativo for escrito: o corpo da notificação NÃO leva dado
// pessoal (nome do cliente, serviço, telefone) — só appointment_id e o tipo do
// evento, com título e texto genéricos. A notificação aparece na tela
// bloqueada e passa pelos logs do provedor.
