import { useSyncExternalStore } from "react";

/**
 * No celular (ponteiro grosso e tela estreita, ou baixa se deitado) o arraste da agenda fica desligado:
 * ele briga com a rolagem, e remarcar é pelo botão "Remarcar" do detalhe do
 * atendimento (A1). No desktop e no tablet o arraste continua.
 */
export const CONSULTA_DO_CELULAR =
  "(pointer: coarse) and (max-width: 767px), (pointer: coarse) and (max-height: 500px)";

function assinar(aviso: () => void) {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const m = window.matchMedia(CONSULTA_DO_CELULAR);
  m.addEventListener("change", aviso);
  return () => m.removeEventListener("change", aviso);
}

const noCelular = () =>
  typeof window !== "undefined" &&
  !!window.matchMedia &&
  window.matchMedia(CONSULTA_DO_CELULAR).matches;

/** `true` quando o arraste de atendimentos está ligado. */
export function useArrastoNaAgenda(): boolean {
  // o servidor não sabe: começa ligado, como sempre foi, e o navegador corrige
  return !useSyncExternalStore(assinar, noCelular, () => false);
}
