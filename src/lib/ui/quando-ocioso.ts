/** Espera de reserva onde não há `requestIdleCallback` (Safari). */
const RESERVA_SEM_OCIOSO_MS = 1500;

/**
 * Chama `fn` uma vez, depois de a página terminar de carregar (`load`) e de o navegador ficar
 * sem trabalho. Serve para o que é enfeite: nunca disputa rede nem processamento com a página.
 * Devolve o cancelamento.
 */
export function quandoOcioso(fn: () => void): () => void {
  let cancelar = () => {};
  const esperarFolga = () => {
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(fn);
      cancelar = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(fn, RESERVA_SEM_OCIOSO_MS);
      cancelar = () => window.clearTimeout(id);
    }
  };
  if (document.readyState === "complete") esperarFolga();
  else {
    window.addEventListener("load", esperarFolga, { once: true });
    cancelar = () => window.removeEventListener("load", esperarFolga);
  }
  return () => cancelar();
}
