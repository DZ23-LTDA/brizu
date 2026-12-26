/**
 * Cache em memória de UMA leitura cara (cidades do catálogo, mapa do site), por processo.
 *
 * - Uma leitura por vez: pedidos juntos esperam a mesma.
 * - A leitura boa vale `validadeMs`. Vencida, `aoVencer` decide: "responder" devolve a anterior na
 *   hora e renova por trás; "esperar" espera a nova, e a anterior só volta se ela falhar ou demorar.
 * - Falhou: a última boa continua servindo até `ultimaBoaValeMs` depois de lida, e nenhuma leitura
 *   nova começa por PAUSA_APOS_FALHA_MS (banco fora do ar não recebe uma leitura por pedido).
 * - Demorou: o primeiro pedido que passa de `esperaMs` avisa, uma vez por leitura, e os seguintes
 *   recebem a última boa sem esperar de novo.
 * - Sem nada que sirva, quem chega espera por no máximo `esperaMs`; a leitura segue por trás.
 * - Leitura parcial (`parcial`) vale só `parcialValeMs` e nunca vira a última boa.
 *
 * Cada cache guarda uma coisa só e não recebe chave: o que muda o resultado (outra fonte, outro
 * domínio) é outro cache, criado no código. Nada que venha do pedido faz a memória crescer.
 */

const HORA_MS = 60 * 60 * 1000;
/** Depois de uma leitura que falha, quanto tempo sem começar outra. */
export const PAUSA_APOS_FALHA_MS = 30_000;
/**
 * Leitura em curso há mais tempo que isto é dada como pendurada: a próxima começa outra. A pendurada não
 * se acumula sem fim: o fetch do Node desiste sozinho em 5 minutos sem resposta.
 */
export const LEITURA_ABANDONADA_MS = 2 * 60 * 1000;

export type LeituraServida<T> = {
  valor: T;
  /** "ultima-boa": vencida, servida porque a renovação ainda não chegou, falhou ou demorou */
  situacao: "boa" | "parcial" | "ultima-boa";
  /** por quanto tempo ainda vale (0 na "ultima-boa") */
  restaMs: number;
};

type Opcoes<T> = {
  ler: () => Promise<T>;
  agora: () => number;
  /** recebe a causa de cada leitura que falha, uma vez por leitura (nunca texto de quem pede) */
  avisarFalha: (erro: unknown) => void;
  /** chamado uma vez por leitura que passa de `esperaMs` */
  avisarDemora?: () => void;
  aoVencer: "responder" | "esperar";
  /** quanto quem pede espera por uma leitura */
  esperaMs: number;
  /** o erro de quem esperou `esperaMs` sem resposta */
  erroDeDemora: () => Error;
  validadeMs?: number;
  ultimaBoaValeMs?: number;
  parcial?: (valor: T) => boolean;
  parcialValeMs?: number;
};

type Guardada<T> = { valor: T; lidaEm: number; pedidaEm: number };
type EmCurso<T> = { leitura: Promise<LeituraServida<T>>; desde: number; demorou: boolean };

export function criarCacheDeLeitura<T>({
  ler,
  agora,
  avisarFalha,
  avisarDemora,
  aoVencer,
  esperaMs,
  erroDeDemora,
  validadeMs = HORA_MS,
  ultimaBoaValeMs = 24 * HORA_MS,
  parcial = () => false,
  parcialValeMs = 0,
}: Opcoes<T>) {
  let boa: Guardada<T> | null = null;
  let incompleta: Guardada<T> | null = null;
  let falha: { erro: unknown; em: number } | null = null;
  let emCurso: EmCurso<T> | null = null;
  /** quando foi pedida a leitura mais nova que já terminou, bem ou mal */
  let terminadaMaisNova = -Infinity;

  /** Uma leitura abandonada que termina depois de outra mais nova não muda a pausa dela. */
  function anotarFim(pedidaEm: number, resultado: typeof falha) {
    if (pedidaEm < terminadaMaisNova) return;
    terminadaMaisNova = pedidaEm;
    falha = resultado;
  }

  function guardar(valor: T, pedidaEm: number): LeituraServida<T> {
    const lida = { valor, lidaEm: agora(), pedidaEm };
    anotarFim(pedidaEm, null);
    // uma leitura abandonada que termina depois da nova não põe dado mais velho no lugar
    if (parcial(valor)) {
      if (!incompleta || pedidaEm >= incompleta.pedidaEm) incompleta = lida;
      return { valor, situacao: "parcial", restaMs: parcialValeMs };
    }
    if (!boa || pedidaEm >= boa.pedidaEm) boa = lida;
    return { valor, situacao: "boa", restaMs: validadeMs };
  }

  function renovar(): EmCurso<T> {
    if (emCurso) return emCurso;
    const desde = agora();
    const leitura: Promise<LeituraServida<T>> = ler()
      .then(
        (valor) => guardar(valor, desde),
        (erro: unknown) => {
          anotarFim(desde, { erro, em: agora() });
          // um registro por leitura, não um por pedido que esperava por ela
          avisarFalha(erro);
          throw erro;
        },
      )
      .finally(() => {
        // só a leitura vigente se retira (uma abandonada que termina depois não apaga a nova)
        if (emCurso?.leitura === leitura) emCurso = null;
      });
    emCurso = { leitura, desde, demorou: false };
    return emCurso;
  }

  /** Espera a leitura até o prazo; estourou, quem espera recebe `erroDeDemora` e ela segue. */
  function comPrazo(atual: EmCurso<T>): Promise<LeituraServida<T>> {
    return new Promise((resolver, rejeitar) => {
      const relogio = setTimeout(() => {
        if (!atual.demorou) avisarDemora?.();
        atual.demorou = true;
        rejeitar(erroDeDemora());
      }, esperaMs);
      atual.leitura.then(
        (lida) => {
          clearTimeout(relogio);
          resolver(lida);
        },
        (erro) => {
          clearTimeout(relogio);
          // depois do prazo ninguém mais espera: rejeitar de novo não faz nada
          rejeitar(erro);
        },
      );
    });
  }

  /** O que está guardado e ainda vale; a incompleta só quando é mais nova que a boa. */
  function valida(): LeituraServida<T> | null {
    if (incompleta && (!boa || incompleta.pedidaEm > boa.pedidaEm)) {
      const restaMs = parcialValeMs - (agora() - incompleta.lidaEm);
      if (restaMs > 0) return { valor: incompleta.valor, situacao: "parcial", restaMs };
    }
    const restaMs = boa ? validadeMs - (agora() - boa.lidaEm) : 0;
    return boa && restaMs > 0 ? { valor: boa.valor, situacao: "boa", restaMs } : null;
  }

  function ultimaBoa(): LeituraServida<T> | null {
    return boa && agora() - boa.lidaEm < ultimaBoaValeMs
      ? { valor: boa.valor, situacao: "ultima-boa", restaMs: 0 }
      : null;
  }

  return {
    async obter(): Promise<LeituraServida<T>> {
      const guardada = valida();
      if (guardada) return guardada;
      // leitura pendurada (conexão que nunca responde) não segura as seguintes para sempre
      if (emCurso && agora() - emCurso.desde >= LEITURA_ABANDONADA_MS) emCurso = null;
      const emPausa = falha !== null && agora() - falha.em < PAUSA_APOS_FALHA_MS;
      const anterior = ultimaBoa();
      if (anterior && aoVencer === "responder") {
        // vencida, mas ainda serve: responde já e renova por trás (uma renovação só)
        if (!emPausa) void renovar().leitura.catch(() => undefined);
        return anterior;
      }
      if (anterior && emCurso?.demorou) return anterior;
      if (emPausa && !emCurso) {
        if (anterior) return anterior;
        // nada que sirva: a mesma falha, sem ir ao banco de novo
        throw falha!.erro;
      }
      try {
        return await comPrazo(renovar());
      } catch (erro) {
        // de novo, e não `anterior`: ela pode ter passado do limite durante a espera
        const reserva = ultimaBoa();
        if (reserva) return reserva;
        throw erro;
      }
    },
  };
}
