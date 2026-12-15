/**
 * Contagem anônima dos passos do /agendar (F27-7B).
 *
 * Conta passagens, não pessoas: sem cookie, sem identificador, sem texto digitado.
 * Cada passo vale uma vez por aba e por loja (marca no sessionStorage, que some
 * ao fechar a aba). O envio é o mais leve possível para não pesar na página:
 * - só acontece quando o navegador está ocioso, depois de a página responder;
 * - o clique que causou o passo nunca espera por ele;
 * - vai por `sendBeacon` (não bloqueia nem a saída da página) e, sem ele, por
 *   `fetch` com `keepalive`;
 * - qualquer falha é engolida: a contagem é indicador, o agendamento é o que vale.
 * O servidor só aceita o nome do passo e o id de uma loja pública
 * (`/api/public/marketplace-event`).
 */

export type PassoDoAgendamento =
  | "booking_started"
  | "service_selected"
  | "professional_selected"
  | "date_selected"
  | "time_selected";

export interface DependenciasDoContador {
  /** Roda a função quando o navegador estiver ocioso; nunca na hora. */
  agendar: (fn: () => void) => void;
  /** Dispara o envio, sem esperar resposta. */
  enviar: (corpo: string) => void;
  /** A marca por aba; `null` quando o navegador não deixa guardar. */
  armazenamento: () => Pick<Storage, "getItem" | "setItem"> | null;
}

const ENDERECO = "/api/public/marketplace-event";
/** Se o navegador nunca ficar ocioso, o envio sai mesmo assim depois disto. */
const LIMITE_DE_ESPERA_MS = 4000;

export function criarContadorDePassos(
  dependencias: DependenciasDoContador,
): (shopId: string | null | undefined, passo: PassoDoAgendamento) => void {
  const vistos = new Set<string>();
  return (shopId, passo) => {
    if (!shopId) return;
    try {
      const chave = `brizu:passo:${shopId}:${passo}`;
      if (vistos.has(chave)) return;
      vistos.add(chave);
      try {
        const guardado = dependencias.armazenamento();
        if (guardado?.getItem(chave)) return;
        guardado?.setItem(chave, "1");
      } catch {
        // sem sessionStorage legível vale a memória da aba; o passo ainda conta
      }
      const corpo = JSON.stringify({ event: passo, shopId });
      dependencias.agendar(() => {
        try {
          dependencias.enviar(corpo);
        } catch {
          // best-effort
        }
      });
    } catch {
      // a contagem nunca atrapalha o agendamento
    }
  };
}

function agendarNoOcio(fn: () => void): void {
  if (typeof window === "undefined") return;
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(fn, { timeout: LIMITE_DE_ESPERA_MS });
    return;
  }
  window.setTimeout(fn, 1500);
}

function enviarSemEsperar(corpo: string): void {
  if (typeof navigator === "undefined") return;
  if (typeof navigator.sendBeacon === "function") {
    const entrou = navigator.sendBeacon(ENDERECO, new Blob([corpo], { type: "application/json" }));
    if (entrou) return;
  }
  void fetch(ENDERECO, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: corpo,
    keepalive: true,
  }).catch(() => {});
}

function armazenamentoDaAba(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** O contador do navegador: use nos efeitos e nos cliques do /agendar. */
export const contarPassoDoAgendamento = criarContadorDePassos({
  agendar: agendarNoOcio,
  enviar: enviarSemEsperar,
  armazenamento: armazenamentoDaAba,
});
