/**
 * Toque curto ao confirmar algo (agendar, cancelar, remarcar, confirmar presença). É sempre um
 * reforço do aviso na tela, nunca o único sinal. O iPhone não vibra pelo navegador, e quem pede
 * menos movimento também não sente.
 */
export function vibrar() {
  if (typeof window === "undefined" || typeof navigator.vibrate !== "function") return;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return;
  try {
    navigator.vibrate(20);
  } catch {
    // navegador que bloqueia a vibração: o aviso na tela já basta
  }
}
