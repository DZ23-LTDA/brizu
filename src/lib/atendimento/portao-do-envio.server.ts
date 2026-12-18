// Portão do envio (F27-10): a finalidade declarada é conferida no banco NO
// INSTANTE do envio. Falha fechada: sem resposta clara, ninguém recebe.
// O registro nunca leva telefone nem nome: só a loja, a finalidade e o código.
import { logger } from "@/lib/infra/logger";
import type { FinalidadeDoEnvio } from "./finalidade-do-envio";

export type ResultadoDoPortao = "liberado" | "bloqueado" | "indisponivel";

export const MOTIVO_ENVIO_BLOQUEADO = "envio_bloqueado";
export const MOTIVO_PORTAO_INDISPONIVEL = "portao_indisponivel";

export async function consultarPortao(
  shopId: string,
  finalidade: FinalidadeDoEnvio | undefined,
): Promise<ResultadoDoPortao> {
  // sem finalidade (chamador antigo ou erro de tipo em tempo de execução): nada sai
  if (!finalidade || typeof finalidade !== "object") return "indisponivel";
  if (finalidade.tipo === "operacional") return "liberado";
  if (finalidade.tipo !== "marketing" && finalidade.tipo !== "avaliacao") return "indisponivel";
  if (!finalidade.clienteId) return "indisponivel";
  const funcao =
    finalidade.tipo === "marketing" ? "brizu_pode_enviar_oferta" : "brizu_pode_pedir_avaliacao";
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.rpc(funcao, {
      _shop_id: shopId,
      _client_id: finalidade.clienteId,
    });
    if (error) {
      logger.warn("[portao-do-envio] consulta falhou; nada é enviado", {
        shopId,
        tipo: finalidade.tipo,
        codigo: error.code ?? "sem_codigo",
      });
      return "indisponivel";
    }
    return data === true ? "liberado" : "bloqueado";
  } catch {
    logger.warn("[portao-do-envio] consulta indisponível; nada é enviado", {
      shopId,
      tipo: finalidade.tipo,
    });
    return "indisponivel";
  }
}

/**
 * Para quem devolve resultado em vez de lançar (Evolution por loja): o motivo
 * de não enviar, ou null quando liberado. Texto, áudio e mídia passam por aqui.
 */
export async function motivoDeBloqueio(
  shopId: string,
  finalidade: FinalidadeDoEnvio | undefined,
): Promise<string | null> {
  const r = await consultarPortao(shopId, finalidade);
  if (r === "bloqueado") return MOTIVO_ENVIO_BLOQUEADO;
  if (r === "indisponivel") return MOTIVO_PORTAO_INDISPONIVEL;
  return null;
}

/** Para quem envia por exceção (hub): lança, sem número no texto do erro. */
export async function exigirPortao(
  shopId: string,
  finalidade: FinalidadeDoEnvio | undefined,
): Promise<void> {
  const r = await consultarPortao(shopId, finalidade);
  if (r === "bloqueado") throw new Error(MOTIVO_ENVIO_BLOQUEADO);
  if (r === "indisponivel") throw new Error(MOTIVO_PORTAO_INDISPONIVEL);
}
