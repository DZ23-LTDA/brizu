import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { idFixo } from "@/lib/infra/id-fixo.server";
import { logger } from "@/lib/infra/logger";

const PRAZO_DO_AVISO_MS = 5_000;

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
}): Promise<void> {
  const id = idFixo(`${aviso.kind}:${aviso.chave}`);
  const { kind, severity, title, message } = aviso;
  try {
    const { error } = await supabaseAdmin
      .from("platform_notifications")
      .upsert({ id, kind, severity, title, message }, { onConflict: "id", ignoreDuplicates: true })
      .abortSignal(AbortSignal.timeout(PRAZO_DO_AVISO_MS));
    if (error) throw new Error(error.message);
  } catch (e) {
    logger.error("[plataforma] aviso não gravado", e, { kind });
  }
}
