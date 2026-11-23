/**
 * Registro guardado do Service Worker (vite-plugin-pwa / Workbox).
 *
 * Regras (skill PWA):
 *  - Nunca registrar em dev / preview Lovable / iframe.
 *  - Suportar kill switch via `?sw=off` — desregistra qualquer SW existente.
 *  - Single entry point — apenas este módulo registra `/sw.js`.
 *  - HTML sempre pela rede, sem cache, com erro offline sem dados privados.
 *  - Somente arquivos públicos do build entram no precache do Workbox.
 */

const SW_URL = "/sw.js";

function hostnameMatches(h: string): boolean {
  return (
    h.startsWith("id-preview--") ||
    h.startsWith("preview--") ||
    (h.includes("lovable.app") && !h.includes("dz23barber.com.br")) ||
    h.includes("lovableproject.com") ||
    h.includes("localhost") ||
    h === "127.0.0.1"
  );
}

async function unregisterMatching(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(
      regs.map(async (r) => {
        const url = r.active?.scriptURL || r.installing?.scriptURL || r.waiting?.scriptURL || "";
        if (url.endsWith(SW_URL)) {
          await r.unregister();
        }
      }),
    );
  } catch {
    // best-effort
  }
}

export function registerPwa(): void {
  if (typeof window === "undefined" || typeof navigator === "undefined") return;
  if (!("serviceWorker" in navigator)) return;

  const inIframe = (() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  })();

  const url = new URL(window.location.href);
  const killSwitch = url.searchParams.get("sw") === "off";
  const host = window.location.hostname;
  const isPreviewHost = hostnameMatches(host);
  const isProd = import.meta.env.PROD;

  if (!isProd || inIframe || isPreviewHost || killSwitch) {
    void unregisterMatching();
    return;
  }

  // O Workbox usa skipWaiting + clientsClaim. Quando um release novo assume
  // uma aba que ainda contém HTML do release anterior, React pode tentar
  // hidratar essa árvore com chunks novos e falhar. Recarregue uma única vez
  // quando um SW novo substituir um controlador que já estava ativo.
  if (navigator.serviceWorker.controller) {
    let reloadStarted = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloadStarted) return;
      reloadStarted = true;
      window.location.reload();
    });
  }

  // Registra após load para não competir com hydration.
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(SW_URL, { scope: "/" }).catch(() => {
      // silencioso — falha de SW nunca quebra o app
    });
  });
}
