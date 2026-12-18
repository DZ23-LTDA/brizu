/**
 * "SAIR" no WhatsApp (F27-9): a mensagem de retorno promete que basta responder.
 * Só vale a mensagem INTEIRA ser o pedido; frase com mais palavras segue para a
 * conversa como sempre. "não quero" e "cancelar" sozinhos ficam de fora: podem
 * responder a um horário oferecido ou pedir o cancelamento dele.
 */
const PEDIDOS = new Set([
  "sair",
  "parar",
  "pare",
  "stop",
  "descadastrar",
  "cancelar mensagens",
  "parar mensagens",
  "parar de receber",
  "nao quero receber",
  "nao quero receber mensagens",
]);

export function ehPedidoDeSair(texto: string | null | undefined): boolean {
  const limpo = (texto ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    // pontuação, emoji e espaço nas pontas ("Sair!", "PARAR. 👍")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
    .replace(/\s+/g, " ");
  return PEDIDOS.has(limpo);
}

/** O começo deste texto é reconhecido por brizu_confirmar_presenca: mudar os dois juntos. */
export function textoDaSaida(loja: string): string {
  return `Pronto. ${loja} não vai mais te mandar ofertas. Os avisos dos seus horários continuam.`;
}
