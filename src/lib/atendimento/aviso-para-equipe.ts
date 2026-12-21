/**
 * R50: o aviso que o sistema deixa para a equipe numa conversa (ex.: a Sofia
 * fez a ação na agenda, mas a confirmação não chegou ao cliente). Ele vale
 * enquanto o pedido de atendente que o trouxe estiver aberto: gravado junto com
 * o pedido (o banco carimba o pedido logo depois do aviso, por isso a folga de
 * um minuto) ou com um pedido já aberto. Pedido encerrado, ou um pedido novo
 * por outro motivo depois, não mostra aviso velho.
 */
export type ConversaComAviso = {
  human_requested: boolean | null;
  human_requested_at: string | null;
  aviso_para_equipe?: string | null;
  aviso_para_equipe_em?: string | null;
};

const FOLGA_MS = 60_000;

export function avisoParaEquipe(conversa: ConversaComAviso): string | null {
  const aviso = conversa.aviso_para_equipe?.trim();
  if (!conversa.human_requested || !aviso || !conversa.aviso_para_equipe_em) return null;
  const avisoEm = Date.parse(conversa.aviso_para_equipe_em);
  const pedidoEm = conversa.human_requested_at ? Date.parse(conversa.human_requested_at) : NaN;
  if (Number.isNaN(avisoEm)) return null;
  if (!Number.isNaN(pedidoEm) && avisoEm < pedidoEm - FOLGA_MS) return null;
  return aviso;
}

/** Início de cada aviso: o título curto antes dos dois-pontos. */
const TITULO_DO_AVISO = /(?:^|\.\s+)([A-ZÀ-Ú][^:.]{2,40}):/g;

/**
 * O rótulo curto do aviso na lista de conversas: o título do aviso ("Confirmação
 * não enviada", "Resposta a conferir", "Resposta sem registro"); com mais de um
 * aviso somado, "Avisos para a equipe". O texto inteiro vai no title do selo.
 */
export function rotuloDoAviso(aviso: string): string {
  const titulos = [...aviso.matchAll(TITULO_DO_AVISO)].map((m) => m[1]!);
  if (titulos.length === 1) return titulos[0]!;
  return titulos.length > 1 ? "Avisos para a equipe" : "Aviso para a equipe";
}
