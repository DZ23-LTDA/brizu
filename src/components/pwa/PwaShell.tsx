import { useEffect, useState } from "react";
import { useRouterState } from "@tanstack/react-router";
import { X, Download, Share } from "lucide-react";
import { ehIos, estaInstalado, instalarApp, usePwaInstall } from "@/lib/infra/pwa-install";
import { escolherManifesto } from "@/lib/infra/manifesto-da-loja";

const TITULO = "Instalar painel de gestão";
const DESCRICAO = "Acesso rápido do celular ou desktop.";

/*
 * O registro do service worker, a captura do pedido de instalação e o
 * manifesto da tela (o da área ou o da loja, R086) ficam no EnfeitesSobDemanda, que roda logo depois da
 * hidratação; este componente (montado só no momento ocioso) cuida do
 * convite para instalar o painel. A conta do cliente tem o próprio (convite-instalar).
 */
export function PwaShell() {
  // R086: na página da loja a área é a do site; /admin e /app sempre a deles
  const area = useRouterState({
    select: (s) => escolherManifesto(s.location.pathname, s.matches).area,
  });
  const estado = usePwaInstall();
  const [iosHint, setIosHint] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  // Quem fechou o banner nesta sessão não o vê de novo ao trocar de tela ou recarregar.
  useEffect(() => {
    try {
      setDismissed(sessionStorage.getItem(`pwa-dismiss-${area}`) === "1");
    } catch {
      setDismissed(false);
    }
  }, [area]);

  // iOS standalone hint (só no painel)
  useEffect(() => {
    if (area !== "admin") return;
    if (estaInstalado()) return;
    if (!ehIos()) return;
    const key = `pwa-ios-hint-${area}`;
    if (sessionStorage.getItem(key)) return;
    setIosHint(true);
  }, [area]);

  // no site o convite é opcional e a conta do cliente tem a folha própria
  if (area !== "admin") return null;
  if (estado === "instalado" || dismissed) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      sessionStorage.setItem(`pwa-dismiss-${area}`, "1");
    } catch {
      // armazenamento bloqueado (aba privada): some só até recarregar
    }
  };

  if (iosHint) {
    return (
      <div className="fixed bottom-4 left-1/2 z-50 w-[min(92vw,420px)] -translate-x-1/2 rounded-xl border border-border bg-card p-4 shadow-lg">
        <div className="flex items-start gap-3">
          <Share className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
          <div className="flex-1 text-sm">
            <p className="font-medium text-foreground">{TITULO}</p>
            <p className="mt-1 text-muted-foreground">
              Toque em <Share className="inline h-3.5 w-3.5" /> Compartilhar e depois em{" "}
              <span className="font-semibold">"Adicionar à Tela de Início"</span>.
            </p>
          </div>
          <button
            onClick={() => {
              setIosHint(false);
              sessionStorage.setItem(`pwa-ios-hint-${area}`, "1");
            }}
            className="rounded-md p-1 text-muted-foreground hover:bg-accent"
            aria-label="Fechar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    );
  }

  if (estado !== "pronto") return null;

  return (
    <div className="fixed bottom-4 left-1/2 z-50 flex w-[min(92vw,420px)] -translate-x-1/2 items-center gap-3 rounded-xl border border-border bg-card p-3 shadow-lg">
      <Download className="h-5 w-5 shrink-0 text-primary" />
      <div className="flex-1 text-sm">
        <p className="font-medium text-foreground">{TITULO}</p>
        <p className="text-xs text-muted-foreground">{DESCRICAO}</p>
      </div>
      <button
        onClick={() => {
          void instalarApp();
        }}
        className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90"
      >
        Instalar
      </button>
      <button
        onClick={dismiss}
        className="rounded-md p-1 text-muted-foreground hover:bg-accent"
        aria-label="Fechar"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
