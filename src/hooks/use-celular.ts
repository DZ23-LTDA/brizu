import { useSyncExternalStore } from "react";

/** Tela de celular: até 767 px de largura (o mesmo corte do md: do Tailwind). */
export const CONSULTA_DE_TELA_DE_CELULAR = "(max-width: 767px)";

function assinar(aviso: () => void) {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const m = window.matchMedia(CONSULTA_DE_TELA_DE_CELULAR);
  m.addEventListener("change", aviso);
  return () => m.removeEventListener("change", aviso);
}

const agora = () =>
  typeof window !== "undefined" &&
  !!window.matchMedia &&
  window.matchMedia(CONSULTA_DE_TELA_DE_CELULAR).matches;

/** `true` em tela de celular. No servidor e na primeira pintura é `false` (desktop). */
export function useCelular(): boolean {
  return useSyncExternalStore(assinar, agora, () => false);
}
