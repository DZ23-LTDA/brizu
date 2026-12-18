/**
 * Rascunhos do Atendimento, um por conversa (`${shopId}:${conversationId}`).
 *
 * Antes era um texto só para a tela inteira, zerado só na troca de loja: ao
 * trocar de conversa, o rascunho acompanhava, e Enviar podia mandar o texto
 * escrito para o cliente A ao cliente B. Respostas atrasadas (sugestão, envio)
 * também caíam na caixa da conversa aberta no momento, não na da conversa
 * pedida. Aqui cada mudança diz de qual conversa é, e nunca sobrescreve o que
 * a pessoa digitou depois.
 *
 * Cada rascunho tem uma VERSÃO, que sobe a cada mudança (inclusive apagar):
 * comparar só o texto deixava uma sugestão atrasada recriar um rascunho que a
 * pessoa escreveu e apagou de propósito.
 */
export type Rascunho = { texto: string; versao: number };
export type Rascunhos = Readonly<Record<string, Rascunho>>;

export function chaveDoRascunho(shopId: string, conversationId: string): string {
  return `${shopId}:${conversationId}`;
}

export function textoDoRascunho(rascunhos: Rascunhos, chave: string | null): string {
  return chave ? (rascunhos[chave]?.texto ?? "") : "";
}

export function versaoDoRascunho(rascunhos: Rascunhos, chave: string | null): number {
  return chave ? (rascunhos[chave]?.versao ?? 0) : 0;
}

/** Mudança do texto (digitação, apagar, envio): a versão sobe. */
export function definirRascunho(rascunhos: Rascunhos, chave: string, texto: string): Rascunhos {
  const atual = rascunhos[chave];
  if ((atual?.texto ?? "") === texto) return rascunhos;
  // a entrada fica mesmo vazia: guarda a versão (apagar também é uma edição)
  return { ...rascunhos, [chave]: { texto, versao: (atual?.versao ?? 0) + 1 } };
}

/**
 * Depois do envio (texto ou mídia com legenda): apaga o rascunho DAQUELA
 * conversa só se ele não mudou desde o clique (mesma versão). Comparar o
 * texto não bastava: um envio que termina tarde apagaria um rascunho novo
 * que por acaso voltou ao mesmo texto.
 */
export function limparSeNaoMudou(
  rascunhos: Rascunhos,
  chave: string,
  versaoDoClique: number,
): Rascunhos {
  return versaoDoRascunho(rascunhos, chave) === versaoDoClique
    ? definirRascunho(rascunhos, chave, "")
    : rascunhos;
}

/**
 * Sugestão da Sofia: entra só na conversa pedida, e só se o rascunho dela não
 * mudou desde o pedido (mesma versão). Nunca sobrescreve nem recria o que a
 * pessoa digitou, ou digitou e apagou, depois do pedido.
 */
export function aplicarSugestao(
  rascunhos: Rascunhos,
  chave: string,
  sugestao: string,
  versaoDoPedido: number,
): Rascunhos {
  return versaoDoRascunho(rascunhos, chave) === versaoDoPedido
    ? definirRascunho(rascunhos, chave, sugestao)
    : rascunhos;
}
