/**
 * Instalação do Brizu como aplicativo (PWA).
 *
 * O navegador dispara `beforeinstallprompt` uma única vez por carga de página,
 * cedo, e quem não estiver ouvindo perde o evento. Por isso a captura fica num
 * único ponto global (iniciada pelo PwaShell no `__root`), e qualquer tela, como
 * a seção "Brizu no seu celular", lê o estado por `usePwaInstall()`.
 *
 * Estados:
 *  - "instalado": já está aberto como app (tela inicial / janela própria).
 *  - "pronto":    o navegador ofereceu a instalação nativa; um toque instala.
 *  - "ios":       iPhone/iPad: o Safari não tem botão nativo, mostramos o passo a passo.
 *  - "manual":    navegador sem o evento (Firefox, Samsung antigo, etc.): instruções do menu.
 */
import { useSyncExternalStore } from "react";

type EventoInstalacao = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

export type EstadoInstalacao = "instalado" | "pronto" | "ios" | "manual";

let pedido: EventoInstalacao | null = null;
let instalou = false;
let iniciado = false;
const ouvintes = new Set<() => void>();

function avisar() {
  for (const f of ouvintes) f();
}

export function estaInstalado(): boolean {
  if (typeof window === "undefined") return false;
  return (
    instalou ||
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function ehIos(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  // iPadOS 13+ se apresenta como Mac; o toque denuncia.
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

/** Começa a ouvir o pedido de instalação. Idempotente; chamado no carregamento do app. */
export function iniciarCapturaInstalacao(): void {
  if (iniciado || typeof window === "undefined") return;
  iniciado = true;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    pedido = e as EventoInstalacao;
    avisar();
  });
  window.addEventListener("appinstalled", () => {
    instalou = true;
    pedido = null;
    avisar();
  });
}

function estadoAtual(): EstadoInstalacao {
  if (estaInstalado()) return "instalado";
  if (pedido) return "pronto";
  if (ehIos()) return "ios";
  return "manual";
}

/**
 * Abre o diálogo nativo de instalação. Devolve true se a pessoa aceitou.
 * O evento só pode ser usado uma vez; depois disso o estado volta ao que o
 * navegador decidir (normalmente "instalado").
 */
export async function instalarApp(): Promise<boolean> {
  const atual = pedido;
  if (!atual) return false;
  pedido = null;
  await atual.prompt();
  const { outcome } = await atual.userChoice;
  if (outcome === "accepted") instalou = true;
  avisar();
  return outcome === "accepted";
}

function inscrever(f: () => void) {
  ouvintes.add(f);
  return () => {
    ouvintes.delete(f);
  };
}

/** Estado da instalação para a interface. No servidor, "manual" (sem botão nativo). */
export function usePwaInstall(): EstadoInstalacao {
  return useSyncExternalStore(inscrever, estadoAtual, () => "manual" as const);
}

// Começa a ouvir assim que o módulo carrega no navegador (o PwaShell importa
// este arquivo no __root), antes mesmo da hidratação terminar.
if (typeof window !== "undefined") iniciarCapturaInstalacao();
