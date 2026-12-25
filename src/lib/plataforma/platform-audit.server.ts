import { logger } from "@/lib/infra/logger";
/**
 * Helpers server-only para registrar eventos no platform_audit_log.
 * Importar APENAS dentro de .handler() de server functions (uso de supabaseAdmin).
 */
import { origemDoPedido } from "@/lib/plataforma/origem-do-pedido.server";

interface AuditEvent {
  action: string;
  actor_id: string | null;
  actor_email?: string | null;
  target_user_id?: string | null;
  target_shop_id?: string | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Devolve se o registro foi gravado. A falha não derruba a operação (uma pausa de emergência não pode
 * depender da auditoria), mas quem chama decide e a tela avisa: nunca passa calada (R64 V15).
 */
export async function logPlatformAudit(ev: AuditEvent): Promise<boolean> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { ip, navegador } = origemDoPedido();

    const { error } = await supabaseAdmin.from("platform_audit_log").insert({
      action: ev.action,
      actor_id: ev.actor_id,
      actor_email: ev.actor_email ?? null,
      target_user_id: ev.target_user_id ?? null,
      target_shop_id: ev.target_shop_id ?? null,
      reason: ev.reason ?? null,
      metadata: (ev.metadata ?? {}) as never,
      ip_address: ip,
      user_agent: navegador,
    } as never);
    if (!error) return true;
    logger.error("[platform-audit] registro não gravado", { acao: ev.action, erro: error.message });
  } catch (err) {
    logger.error("[platform-audit] registro não gravado", err);
  }
  return false;
}

/**
 * Para o que abre a conta de outra pessoa (entrar como ela, link de recuperação): o registro vem ANTES, e sem
 * registro a ação não acontece. Se ela falhar depois, outro evento ("<ação>_failed") diz que não aconteceu.
 */
export async function comAuditoriaAntes<T>(
  ev: AuditEvent,
  agir: () => Promise<T>,
  semRegistro = "Não foi possível registrar esta ação na auditoria, então ela não foi feita. Tente de novo.",
): Promise<T> {
  if (!(await logPlatformAudit(ev))) throw new Error(semRegistro);
  try {
    return await agir();
  } catch (erro) {
    await logPlatformAudit({ ...ev, action: `${ev.action}_failed` });
    throw erro;
  }
}
