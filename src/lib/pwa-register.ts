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

/** Evento disparado quando uma versão nova do app assumiu esta aba. */
export const EVENTO_NOVA_VERSAO = "brizu:nova-versao";

let novaVersaoPronta = false;
let ouvindoErroDeChunk = false;
let ouvindoTrocaDeVersao = false;
/** Já existe versão nova esperando a próxima navegação? */
export function haNovaVersao(): boolean {
  return novaVersaoPronta;
}

function hostnameMatches(h: string): boolean {
  return (
    h.startsWith("id-preview--") ||
    h.startsWith("preview--") ||
    (h.includes("lovable.app") && !h.includes("brizu.com.br")) ||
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

function avisarNovaVersao(): void {
  if (novaVersaoPronta) return;
  novaVersaoPronta = true;
  window.dispatchEvent(new Event(EVENTO_NOVA_VERSAO));
}

export function registerPwa(): void {
  if (typeof window === "undefined" || typeof navigator === "undefined") return;
  // parte antiga do app que sumiu (deploy novo): mostra o aviso de nova versão
  // (com "Atualizar"), em qualquer ambiente, inclusive sem service worker. Uma
  // vez só por página, mesmo se registerPwa for chamado de novo.
  if (!ouvindoErroDeChunk) {
    ouvindoErroDeChunk = true;
    window.addEventListener("vite:preloadError", () => avisarNovaVersao());
  }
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
  // build de produção para teste no PC (VITE_PWA_LOCAL=1) pode registrar em
  // localhost; preview da Lovable e iframe continuam bloqueados
  const testeLocal =
    import.meta.env.VITE_PWA_LOCAL === "1" && (host === "localhost" || host === "127.0.0.1");
  const isPreviewHost = hostnameMatches(host) && !testeLocal;
  const isProd = import.meta.env.PROD;

  if (!isProd || inIframe || isPreviewHost || killSwitch) {
    void unregisterMatching();
    return;
  }

  // O Workbox usa skipWaiting + clientsClaim. Quando um release novo assume
  // uma aba que ainda contém HTML do release anterior, os chunks antigos podem
  // sumir. Em vez de recarregar NA HORA (perdendo o que a pessoa digitava), a
  // aba é avisada: o AvisoNovaVersao mostra "Nova versão" e a próxima troca de página vira
  // carregamento completo. Nunca recarrega sozinho: no celular, trocar de app
  // deixa a aba escondida com o formulário ainda preenchido.
  // O ouvinte é instalado SEMPRE (inclusive na primeira visita, antes de haver
  // controlador): a primeira tomada de controle é a instalação, não versão nova;
  // as seguintes são versão nova.
  // Instalado uma vez só por página (registerPwa pode rodar de novo em HMR).
  if (!ouvindoTrocaDeVersao) {
    ouvindoTrocaDeVersao = true;
    let jaTinhaControle = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!jaTinhaControle) {
        jaTinhaControle = true;
        return;
      }
      avisarNovaVersao();
    });
  }

  // Registra após o load para não competir com a hidratação. Se o load JÁ
  // aconteceu (import tardio, aba restaurada), registra agora: senão o SW nunca
  // seria registrado e push e aviso de versão ficariam mortos.
  const registrar = () => {
    navigator.serviceWorker.register(SW_URL, { scope: "/" }).catch(() => {
      // silencioso — falha de SW nunca quebra o app
    });
  };
  if (document.readyState === "complete") registrar();
  else window.addEventListener("load", registrar, { once: true });
}
