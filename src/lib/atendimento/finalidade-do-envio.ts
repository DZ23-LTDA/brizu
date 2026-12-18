// Finalidade de um envio de WhatsApp (F27-10). Todo envio DECLARA a finalidade;
// não há valor padrão: esquecer não compila. O portão (portao-do-envio.server.ts)
// decide no instante do envio:
//  * operacional: confirmação, lembrete, resposta, cobrança, código, SAIR. Não
//    leva oferta; oferta vai só por Campanhas;
//  * avaliacao: pedido de avaliação pós-atendimento. Não exige aceite de
//    marketing, mas quem pediu para sair não recebe;
//  * marketing: oferta. Só com o aceite do PRÓPRIO cliente vigente agora.
export type FinalidadeDoEnvio =
  | { readonly tipo: "operacional" }
  | { readonly tipo: "avaliacao"; readonly clienteId: string }
  | { readonly tipo: "marketing"; readonly clienteId: string };

export const OPERACIONAL: FinalidadeDoEnvio = Object.freeze({ tipo: "operacional" as const });

export function avaliacao(clienteId: string): FinalidadeDoEnvio {
  return Object.freeze({ tipo: "avaliacao" as const, clienteId });
}

export function oferta(clienteId: string): FinalidadeDoEnvio {
  return Object.freeze({ tipo: "marketing" as const, clienteId });
}

/** Opções de envio com a finalidade OBRIGATÓRIA (sem valor padrão). */
export type OpcoesDeEnvio = { finalidade: FinalidadeDoEnvio; retries?: number };
