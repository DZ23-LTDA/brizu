import { logger } from "@/lib/infra/logger";
/**
 * Helpers server-only para registrar eventos no platform_audit_log.
 * Importar APENAS dentro de .handler() de server functions (uso de supabaseAdmin).
 */
import { getRequest, getRequestHeader } from "@tanstack/react-start/server";
import { getClientIp } from "@/lib/infra/rate-limit.server";

interface AuditEvent {
  action: string;
  actor_id: string | null;
  actor_email?: string | null;
  target_user_id?: string | null;
  target_shop_id?: string | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}

export async function logPlatformAudit(ev: AuditEvent): Promise<void> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let ip: string | undefined;
    let ua: string | undefined;
    try {
      const lido = getClientIp(getRequest());
      if (lido !== "unknown") ip = lido;
      ua = getRequestHeader("user-agent") || undefined;
    } catch {
      /* outside request context */
    }

    await supabaseAdmin.from("platform_audit_log").insert({
      action: ev.action,
      actor_id: ev.actor_id,
      actor_email: ev.actor_email ?? null,
      target_user_id: ev.target_user_id ?? null,
      target_shop_id: ev.target_shop_id ?? null,
      reason: ev.reason ?? null,
      metadata: (ev.metadata ?? {}) as never,
      ip_address: ip ?? null,
      user_agent: ua ?? null,
    } as never);
  } catch (err) {
    // Auditoria nunca pode quebrar a operação principal.
    logger.error("[platform-audit] failed to log", err);
  }
}
