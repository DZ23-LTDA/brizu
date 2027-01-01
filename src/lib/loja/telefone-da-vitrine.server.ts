import { getRequest } from "@tanstack/react-start/server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { checkRateLimit, getClientIp } from "@/lib/infra/rate-limit.server";
import { logger } from "@/lib/infra/logger";

/**
 * Telefone de UM estabelecimento, reivindicado e visível na vitrine (a regra é do banco,
 * brizu_telefone_da_vitrine). As listas públicas não o trazem: pedir um a um, com limite por
 * IP, é o que encarece copiar o telefone de todos. Passou do limite ou falhou: sem telefone, e
 * o resto da página segue.
 */
export async function telefoneDaVitrine(shopId: string): Promise<string | null> {
  try {
    const ip = getClientIp(getRequest());
    // 120 em 5 min cabe num IP de operadora com muita gente; IP desconhecido divide um balde maior
    const limite = await checkRateLimit(
      `telefone-da-vitrine:${ip}`,
      ip === "unknown" ? 600 : 120,
      300,
    );
    if (!limite.allowed) return null;
    const { data, error } = await supabaseAdmin.rpc("brizu_telefone_da_vitrine", {
      _shop_id: shopId,
    });
    if (error) logger.warn("[telefone-da-vitrine] não lido", { codigo: error.code });
    return data ?? null;
  } catch (e) {
    logger.warn("[telefone-da-vitrine] não lido", e);
    return null;
  }
}
