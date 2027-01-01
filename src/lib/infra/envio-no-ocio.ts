/** Envio das contagens anônimas, o mais leve possível: nunca segura a página nem o clique. */

/** Se o navegador nunca ficar ocioso, o envio sai mesmo assim depois disto. */
const LIMITE_DE_ESPERA_MS = 4000;

export function agendarNoOcio(fn: () => void): void {
  if (typeof window === "undefined") return;
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(fn, { timeout: LIMITE_DE_ESPERA_MS });
    return;
  }
  window.setTimeout(fn, 1500);
}

export function enviarSemEsperar(endereco: string, corpo: string): void {
  if (typeof navigator === "undefined") return;
  if (typeof navigator.sendBeacon === "function") {
    const entrou = navigator.sendBeacon(endereco, new Blob([corpo], { type: "application/json" }));
    if (entrou) return;
  }
  void fetch(endereco, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: corpo,
    keepalive: true,
  }).catch(() => {});
}
