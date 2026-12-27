// Finalidade de um envio de WhatsApp (F27-10). Todo envio DECLARA a finalidade;
// não há valor padrão: esquecer não compila. O portão (portao-do-envio.server.ts)
// decide no instante do envio:
//  * operacional: confirmação, lembrete, cobrança. Não leva oferta; oferta vai só
//    por Campanhas;
//  * resposta: a quem acabou de escrever, na própria conversa. É a única que sai
//    para um número que saiu da conta da pessoa (migração 20261124003447);
//  * avaliacao: pedido de avaliação pós-atendimento. Não exige aceite de
//    marketing, mas quem pediu para sair não recebe;
//  * marketing: oferta. Só com o aceite do PRÓPRIO cliente vigente agora.
export type FinalidadeDoEnvio =
  | { readonly tipo: "operacional" }
  | { readonly tipo: "resposta" }
  | { readonly tipo: "avaliacao"; readonly clienteId: string }
  | { readonly tipo: "marketing"; readonly clienteId: string };

export const OPERACIONAL: FinalidadeDoEnvio = Object.freeze({ tipo: "operacional" as const });

export const RESPOSTA: FinalidadeDoEnvio = Object.freeze({ tipo: "resposta" as const });

export function avaliacao(clienteId: string): FinalidadeDoEnvio {
  return Object.freeze({ tipo: "avaliacao" as const, clienteId });
}

export function oferta(clienteId: string): FinalidadeDoEnvio {
  return Object.freeze({ tipo: "marketing" as const, clienteId });
}

/** Opções de envio com a finalidade OBRIGATÓRIA (sem valor padrão). */
export type OpcoesDeEnvio = {
  finalidade: FinalidadeDoEnvio;
  retries?: number;
  /**
   * Última conferência logo antes do POST ao provedor, depois das conferências
   * do portão e da instância (que não têm prazo próprio): devolve o motivo para
   * NÃO enviar, ou null. A Sofia confere aqui se a reserva do envio ainda é
   * dela, para que uma espera longa antes do POST não deixe sair uma resposta
   * que outra tentativa já mandou para a equipe conferir.
   */
  antesDoPost?: () => Promise<string | null>;
};
