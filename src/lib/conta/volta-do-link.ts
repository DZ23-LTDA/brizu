/**
 * Para onde a pessoa ia quando pediu o link de entrada. Fica neste navegador, por uma hora: o e-mail não leva endereço de retorno.
 * Aberto em outro aparelho, o link entra e o login escolhe a área.
 */
import { sanitizeInternalRedirect } from "@/lib/conta/safe-redirect";

const CHAVE = "brizu-volta-do-link";
const PRAZO_MS = 60 * 60 * 1000;

export function guardarVoltaDoLink(destino: string | null): void {
  try {
    if (destino) {
      window.localStorage.setItem(CHAVE, JSON.stringify({ destino, em: Date.now() }));
    } else {
      window.localStorage.removeItem(CHAVE);
    }
  } catch {
    // armazenamento bloqueado: o link entra e o login escolhe a área
  }
}

/** Vale uma vez. */
export function usarVoltaDoLink(): string | null {
  try {
    const lido = window.localStorage.getItem(CHAVE);
    window.localStorage.removeItem(CHAVE);
    const { destino, em } = JSON.parse(lido ?? "{}") as { destino?: unknown; em?: unknown };
    if (typeof destino !== "string" || typeof em !== "number") return null;
    return Date.now() - em <= PRAZO_MS ? sanitizeInternalRedirect(destino) : null;
  } catch {
    return null;
  }
}
