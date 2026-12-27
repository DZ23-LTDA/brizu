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
    /** Duas horas cheias no mesmo dia. A conversa é uma por número em cada estabelecimento. */
    porConversaNoDia: 60,
    /**
     * 10 profissionais x 10 atendimentos x 26 dias = 2.600 no mês. Se 1 em cada 4
     * for marcado com a Sofia, a 8 respostas cada, são 5.200; arredondado para cima.
     */
    porEstabelecimentoNoMes: 6000,
  },
  audio: {
    /** Quem só fala por áudio manda um ou dois por resposta: metade das 30 já é uso intenso. */
    porConversaNaHora: 15,
    porConversaNoDia: 30,
    /** Metade das respostas do mês, pela mesma conta. */
    porEstabelecimentoNoMes: 3000,
  },
} as const;

/**
 * Parte do mês que quem ainda não é cliente pode usar: números falsos não tiram a Sofia
 * de quem já é atendido ali. São 4.200 respostas, ou 525 conversas novas de 8 respostas.
 */
export const PARTE_DE_QUEM_NAO_E_CLIENTE = 0.7;

/**
 * Limites dos botões de IA do atendimento, que a equipe aciona: sem eles, um script com a conta de alguém da equipe gasta
 * sem fim. Passou do limite, só o botão para: escrever a resposta continua igual.
 */
export const LIMITES_DOS_BOTOES_DE_IA = {
  sugestao: {
    /** Uma sugestão a cada 20 segundos, sem parar: quem lê antes de enviar não chega lá. */
    porPessoa: 30,
    janelaDaPessoaEmMinutos: 10,
    /** Cinco pessoas atendendo o dia todo, com 100 sugestões cada uma. */
    porEstabelecimentoNoDia: 500,
  },
  /** Cada conversa já espera entre duas análises: 200 são 200 conversas diferentes num dia. */
  analise: { porEstabelecimentoNoDia: 200 },
} as const;

/** Parte do teto do mês a partir da qual a tela de custos mostra o estabelecimento como perto do limite. */
export const PERTO_DO_TETO = 0.8;

export type UsoDaIa = keyof typeof TETOS_DA_IA;

/** kinds dos avisos em platform_notifications, lidos pelo sino do painel (brizu_avisos_do_sino). */
export const AVISO_TETO_DO_MES = "sofia.teto_do_mes";
export const AVISO_SEM_CONTATOS_NOVOS = "sofia.sem_contatos_novos";
export const AVISO_SEM_AUDIOS = "sofia.sem_audios";

/** kind do aviso à plataforma: o estabelecimento gasta a IA rápido demais. */
export const AVISO_GASTO_ACELERADO = "sofia.gasto_acelerado";

/** Já usou 20% do mês e passou do dobro do que o dia do mês pediria. */
export function gastoAcelerado(usado: number, limite: number, agora: Date): boolean {
  const inicio = Date.parse(inicioDoMesDoTeto(agora));
  const [ano, mes] = mesDoTeto(agora).split("-").map(Number) as [number, number];
  // Brasília não tem horário de verão: o mês seguinte começa às 3h de Greenwich
  const decorrido = (agora.getTime() - inicio) / (Date.UTC(ano, mes, 1, 3) - inicio);
  return usado >= limite * 0.2 && usado > 2 * limite * decorrido;
}

/** Mês de calendário no relógio da plataforma (AAAA-MM): vira igual para todos. */
export const mesDoTeto = (agora: Date): string => diaNaLoja(agora, FUSO_PLATAFORMA).slice(0, 7);

/** Instante em que o mês do teto começou (Brasília, sem horário de verão). */
export const inicioDoMesDoTeto = (agora: Date): string =>
  new Date(`${mesDoTeto(agora)}-01T00:00:00-03:00`).toISOString();

/** Contador do estabelecimento no mês, em rate_limit_buckets. */
export const chaveDoMes = (uso: UsoDaIa, shopId: string, agora: Date): string =>
  `sofia-wa:${uso}:mes:${shopId}:${mesDoTeto(agora)}`;
/** Filtro (like) dos contadores de todos os estabelecimentos no mês. */
export const chavesDoMes = (uso: UsoDaIa, agora: Date): string => chaveDoMes(uso, "%", agora);
