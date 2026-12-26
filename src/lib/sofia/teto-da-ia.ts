import { diaNaLoja, FUSO_PLATAFORMA } from "@/lib/shop-clock";

/**
 * Tetos da IA da Sofia no WhatsApp: sem eles, um número insistente gera resposta
 * de modelo e transcrição (as duas pagas) sem fim. O que passa do teto não se
 * perde: a mensagem fica gravada e a conversa vai para a equipe
 * (sofia-barber.server.ts). Os números são estimativas de uso, sem medição real:
 * rever com o consumo do primeiro mês.
 */
export const TETOS_DA_IA = {
  resposta: {
    /** Marcar um horário leva de 6 a 10 respostas: 30 são três marcações inteiras em uma hora. */
    porConversaNaHora: 30,
    /**
     * 10 profissionais x 10 atendimentos x 26 dias = 2.600 no mês. Se 1 em cada 4
     * for marcado com a Sofia, a 8 respostas cada, são 5.200; arredondado para cima.
     */
    porEstabelecimentoNoMes: 6000,
  },
  audio: {
    /** Quem só fala por áudio manda um ou dois por resposta: metade das 30 já é uso intenso. */
    porConversaNaHora: 15,
    /** Metade das respostas do mês, pela mesma conta. */
    porEstabelecimentoNoMes: 3000,
  },
} as const;

export type UsoDaIa = keyof typeof TETOS_DA_IA;

/** kind do aviso em platform_notifications, lido pelo sino do painel. */
export const AVISO_TETO_DO_MES = "sofia.teto_do_mes";

/** Mês de calendário no relógio da plataforma (AAAA-MM): vira igual para todos. */
export const mesDoTeto = (agora: Date): string => diaNaLoja(agora, FUSO_PLATAFORMA).slice(0, 7);

/** Instante em que o mês do teto começou (Brasília, sem horário de verão). */
export const inicioDoMesDoTeto = (agora: Date): string =>
  new Date(`${mesDoTeto(agora)}-01T00:00:00-03:00`).toISOString();
