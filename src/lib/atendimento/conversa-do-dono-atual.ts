/**
 * O que da conversa antiga pode ir a um provedor de IA. Número parado pode ter mudado de dono: só segue o
 * trecho depois da última interrupção longa e, com a ficha a conferir (3279), só o que veio depois da dúvida.
 * A equipe continua vendo a conversa inteira no painel: o corte é só do que sai.
 */

/** Espelho do prazo de `private.brizu_parada` (003279): o teste confere que são o mesmo. */
export const DIAS_DE_PARADA = 90;
const PARADA_MS = DIAS_DE_PARADA * 24 * 60 * 60 * 1000;

type Mensagem = { direction: string; created_at: string };

export function soDoDonoAtual<T extends Mensagem>(
  /** da mais antiga para a mais nova */
  mensagens: readonly T[],
  aConferirDesde: string | null,
  {
    atendida = false,
    agora = Date.now(),
  }: {
    /** a última é a mensagem que se está respondendo: vai sempre */
    atendida?: boolean;
    agora?: number;
  } = {},
): T[] {
  const desde = aConferirDesde ? Date.parse(aConferirDesde) : -Infinity;
  const saida: T[] = [];
  // o que o número escreveu mais antigo entre o que já entrou: a interrupção se mede por quem escreve,
  // e um aviso nosso no meio dela não a desfaz. Começa em agora: número calado há muito não leva nada
  let marco = agora;
  for (let i = mensagens.length - 1; i >= 0; i--) {
    const m = mensagens[i]!;
    const em = Date.parse(m.created_at);
    const aRespondida = atendida && i === mensagens.length - 1;
    if (!aRespondida && (em < desde || marco - em > PARADA_MS)) break;
    saida.push(m);
    if (m.direction === "inbound") marco = em;
  }
  saida.reverse();
  if (saida.length === mensagens.length) return saida;
  // houve corte: o que mandamos antes da primeira mensagem do trecho ainda era para quem usava o número
  const primeira = saida.findIndex((m) => m.direction === "inbound");
  return primeira < 0 ? [] : saida.slice(primeira);
}

/**
 * O resumo guardado do contato só vale se foi feito sobre o trecho que ainda segue: feito antes do corte,
 * ele conta o que era de quem usava o número antes.
 */
export function resumoAindaVale(
  analisadoEm: string | null | undefined,
  seguem: readonly Mensagem[],
  cortou: boolean,
): boolean {
  const inicio = seguem[0] ? Date.parse(seguem[0].created_at) : Date.now();
  const em = analisadoEm ? Date.parse(analisadoEm) : NaN;
  if (Number.isNaN(em)) return false;
  return cortou ? em >= inicio : inicio - em <= PARADA_MS;
}
