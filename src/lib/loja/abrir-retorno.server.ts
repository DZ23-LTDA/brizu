import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";

/** O serviço do convite, ou nulo. Limite por rede: o código não se adivinha, e tentar muitos também não rende. */
export async function abrirRetornoNoServidor(slug: string, codigo: string): Promise<string | null> {
  const { getRequest } = await import("@tanstack/react-start/server");
  const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
  const limite = await checkRateLimit(`abrir-retorno:${getClientIp(getRequest())}`, 30, 300);
  if (!limite.allowed) return null;
  const { data, error } = await supabaseAdmin.rpc("brizu_abrir_retorno", {
    _slug: slug,
    _codigo: codigo,
  });
  if (error) {
    logger.warn("[abrir-retorno] leitura falhou", { codigo: error.code });
    return null;
  }
  return data;
}
