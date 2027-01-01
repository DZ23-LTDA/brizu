import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { idFixo } from "@/lib/infra/id-fixo.server";
import { logger } from "@/lib/infra/logger";

const PRAZO_DO_AVISO_MS = 5_000;

const idDoAviso = (kind: string, chave: string) => idFixo(`${kind}:${chave}`);

/** Fecha o aviso daquela `chave`, se estiver aberto. Nunca lança, como quem avisa. */
export async function resolverAvisoDaPlataforma(kind: string, chave: string): Promise<void> {
  try {
    const { error } = await supabaseAdmin
      .from("platform_notifications")
      .update({ resolved_at: new Date().toISOString() })
      .eq("id", idDoAviso(kind, chave))
      .is("resolved_at", null)
      .abortSignal(AbortSignal.timeout(PRAZO_DO_AVISO_MS));
    if (error) throw new Error(error.message);
  } catch (e) {
    logger.error("[plataforma] aviso não fechado", e, { kind });
  }
}

/**
 * Aviso à super administração, sem estabelecimento de origem, uma vez só por `chave` (ponha nela a hora ou o dia). Nunca lança: quem avisa
 * não pode parar por causa do aviso. O texto não leva dado de pessoa.
 */
export async function avisarAPlataforma(aviso: {
  kind: string;
  chave: string;
  severity: "critical" | "warning";
  title: string;
  message: string;
  /** Só identificadores, para quem confere depois se o aviso ainda vale. */
  metadata?: Record<string, string>;
}): Promise<void> {
  const id = idDoAviso(aviso.kind, aviso.chave);
  const { kind, severity, title, message, metadata } = aviso;
  try {
    const { error } = await supabaseAdmin
      .from("platform_notifications")
      .upsert(
        { id, kind, severity, title, message, ...(metadata ? { metadata } : {}) },
        { onConflict: "id", ignoreDuplicates: true },
      )
      .abortSignal(AbortSignal.timeout(PRAZO_DO_AVISO_MS));
    if (error) throw new Error(error.message);
  } catch (e) {
    logger.error("[plataforma] aviso não gravado", e, { kind });
  }
}
