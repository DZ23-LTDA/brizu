/** O servidor recusou uma ação porque o login não é recente: a tela pede para entrar de novo e volta ao mesmo lugar. */
export const CONFIRMACAO_NECESSARIA = "Por segurança, entre de novo para continuar.";

const EVENTO = "brizu:confirmar-entrada";

export function pedirConfirmacao(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENTO));
}

export function aoPedirConfirmacao(fazer: () => void): () => void {
  window.addEventListener(EVENTO, fazer);
  return () => window.removeEventListener(EVENTO, fazer);
}
