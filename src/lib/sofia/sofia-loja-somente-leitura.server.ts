import {
  MENSAGEM_LOJA_SEM_AGENDAMENTO,
  MOTIVO_LOJA_SOMENTE_LEITURA,
  encaminharParaEquipe,
} from "@/lib/atendimento/ficha-pelo-whatsapp.server";
import { logger } from "@/lib/infra/logger";

/**
 * Loja somente leitura (F26, etapa 5, migração 20261124002450): o banco recusa a
 * marcação e a remarcação da Sofia com 'shop_read_only'. O cliente ouve a frase
 * NEUTRA MENSAGEM_LOJA_SEM_AGENDAMENTO (privacidade da dona: nada de plano,
 * pagamento ou assinatura) e a conversa vai para a equipe no Atendimento, pelo
 * mesmo encaminhamento do número ambíguo (encaminharParaEquipe).
 */
export const CODIGO_SHOP_READ_ONLY = "shop_read_only";

/** Resposta da ferramenta da Sofia: o código também é neutro (o modelo não o repete ao cliente). */
export type RespostaLojaSemAgendamento = {
  ok: false;
  error: "loja_sem_agendamento_por_aqui";
  message: string;
};

/**
 * O que a ferramenta devolve quando o banco recusou com 'shop_read_only': a
 * frase neutra, com a conversa encaminhada para a equipe. A frase não promete
 * que a equipe vai responder, então vale mesmo se o encaminhamento falhar (fica
 * no log).
 */
export async function respostaLojaSemAgendamento(
  shopId: string,
  conversaId: string,
): Promise<RespostaLojaSemAgendamento> {
  const marcada = await encaminharParaEquipe(shopId, conversaId, MOTIVO_LOJA_SOMENTE_LEITURA);
  if (!marcada) {
    logger.warn("[sofia] loja somente leitura: a conversa não ficou marcada para a equipe", {
      shopId,
      conversaId,
    });
  }
  return {
    ok: false,
    error: "loja_sem_agendamento_por_aqui",
    message: `Responda ao cliente exatamente isto, sem acrescentar o motivo: "${MENSAGEM_LOJA_SEM_AGENDAMENTO}"`,
  };
}
