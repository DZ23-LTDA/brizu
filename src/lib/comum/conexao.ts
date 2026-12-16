import { useSyncExternalStore } from "react";

/**
 * Estado da conexão do aparelho (`navigator.onLine` + eventos online/offline).
 *
 * O navegador só afirma "sem conexão" com certeza (modo avião, sem rede): "com
 * conexão" pode ser só uma rede sem internet. Serve para avisar a pessoa e
 * explicar a falha, nunca para decidir se uma chamada vale a pena.
 */
function assinar(aoMudar: () => void): () => void {
  window.addEventListener("online", aoMudar);
  window.addEventListener("offline", aoMudar);
  return () => {
    window.removeEventListener("online", aoMudar);
    window.removeEventListener("offline", aoMudar);
  };
}

const lerAgora = () => navigator.onLine;
// no servidor e na hidratação vale "com conexão": quem está offline vê o aviso logo depois
const lerNoServidor = () => true;

export function useOnline(): boolean {
  return useSyncExternalStore(assinar, lerAgora, lerNoServidor);
}
