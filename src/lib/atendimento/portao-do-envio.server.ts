// Portão do envio (F27-10): a finalidade declarada é conferida no banco NO
// INSTANTE do envio. Falha fechada: sem resposta clara, ninguém recebe.
// O registro nunca leva telefone nem nome: só a loja, a finalidade e o código.
import { logger } from "@/lib/infra/logger";
import type { FinalidadeDoEnvio } from "./finalidade-do-envio";

type ResultadoDoPortao = "liberado" | "bloqueado" | "numero_saiu" | "indisponivel";

export const MOTIVO_ENVIO_BLOQUEADO = "envio_bloqueado";
export const MOTIVO_NUMERO_SAIU = "numero_saiu_da_conta";
export const MOTIVO_PORTAO_INDISPONIVEL = "portao_indisponivel";

const MOTIVOS: Record<Exclude<ResultadoDoPortao, "liberado">, string> = {
  bloqueado: MOTIVO_ENVIO_BLOQUEADO,
  numero_saiu: MOTIVO_NUMERO_SAIU,
  indisponivel: MOTIVO_PORTAO_INDISPONIVEL,
};

/** true ou false do banco; null quando ele não respondeu (e o motivo fica no log). */
async function perguntar(
  shopId: string,
  tipo: FinalidadeDoEnvio["tipo"],
  funcao: "brizu_pode_enviar_oferta" | "brizu_pode_pedir_avaliacao" | "brizu_numero_recebe",
  dado: { _client_id: string } | { _fone: string },
): Promise<boolean | null> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const banco = supabaseAdmin as unknown as {
      rpc(
        nome: string,
        args: Record<string, string>,
      ): PromiseLike<{ data: unknown; error: { code?: string } | null }>;
    };
    const { data, error } = await banco.rpc(funcao, { _shop_id: shopId, ...dado });
    if (error) {
      logger.warn("[portao-do-envio] consulta falhou; nada é enviado", {
        shopId,
        tipo,
        codigo: error.code ?? "sem_codigo",
      });
      return null;
    }
    return data === true;
  } catch {
    logger.warn("[portao-do-envio] consulta indisponível; nada é enviado", { shopId, tipo });
    return null;
  }
}

export async function consultarPortao(
  shopId: string,
  finalidade: FinalidadeDoEnvio | undefined,
  fone: string,
): Promise<ResultadoDoPortao> {
  // sem finalidade (chamador antigo ou erro de tipo em tempo de execução): nada sai
  if (!finalidade || typeof finalidade !== "object") return "indisponivel";
  // quem escreveu recebe a resposta: o que ela pode dizer é conferido por quem a monta
  if (finalidade.tipo === "resposta") return "liberado";
  if (finalidade.tipo === "marketing" || finalidade.tipo === "avaliacao") {
    if (!finalidade.clienteId) return "indisponivel";
    const aceita = await perguntar(
      shopId,
      finalidade.tipo,
      finalidade.tipo === "marketing" ? "brizu_pode_enviar_oferta" : "brizu_pode_pedir_avaliacao",
      { _client_id: finalidade.clienteId },
    );
    if (aceita !== true) return aceita === null ? "indisponivel" : "bloqueado";
  } else if (finalidade.tipo !== "operacional") return "indisponivel";
  // o número saiu da conta da pessoa, e pode ser de outra: espera o estabelecimento confirmar
  const recebe = await perguntar(shopId, finalidade.tipo, "brizu_numero_recebe", { _fone: fone });
  if (recebe === null) return "indisponivel";
  return recebe ? "liberado" : "numero_saiu";
}

/**
 * Para quem devolve resultado em vez de lançar (Evolution por loja): o motivo
 * de não enviar, ou null quando liberado. Texto, áudio e mídia passam por aqui.
 */
export async function motivoDeBloqueio(
  shopId: string,
  finalidade: FinalidadeDoEnvio | undefined,
  fone: string,
): Promise<string | null> {
  const r = await consultarPortao(shopId, finalidade, fone);
  return r === "liberado" ? null : MOTIVOS[r];
}

/** Para quem envia por exceção (hub): lança, sem número no texto do erro. */
export async function exigirPortao(
  shopId: string,
  finalidade: FinalidadeDoEnvio | undefined,
  fone: string,
): Promise<void> {
  const motivo = await motivoDeBloqueio(shopId, finalidade, fone);
  if (motivo) throw new Error(motivo);
}
