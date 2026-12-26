import { useEffect, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EVENTO_NOVA_VERSAO, haNovaVersao } from "@/lib/infra/pwa-register";

/**
 * Versão nova do Brizu assumiu esta aba (service worker): em vez de recarregar
 * no meio do que a pessoa faz, um aviso discreto oferece "Atualizar" e a
 * próxima navegação já vira carregamento completo (os arquivos antigos podem
 * ter sumido do cache). Experiência de aplicativo, sem perder o que foi digitado.
 */
export function AvisoNovaVersao() {
  const router = useRouter();
  const [novaVersao, setNovaVersao] = useState(false);

  useEffect(() => {
    if (haNovaVersao()) setNovaVersao(true);
    const aoChegar = () => setNovaVersao(true);
    window.addEventListener(EVENTO_NOVA_VERSAO, aoChegar);
    return () => window.removeEventListener(EVENTO_NOVA_VERSAO, aoChegar);
  }, []);

  useEffect(() => {
    if (!novaVersao) return;
    // próxima troca de PÁGINA (não de filtro/busca na mesma página), uma vez:
    // carregamento completo do destino
    let usado = false;
    return router.subscribe("onBeforeNavigate", (evento) => {
      if (usado) return;
      // o próprio roteador diz se a PÁGINA muda (filtro/busca não conta)
      if (!evento.pathChanged) return;
      usado = true;
      window.location.assign(evento.toLocation.href);
    });
  }, [novaVersao, router]);

  if (!novaVersao) return null;

  return (
    <div
      role="status"
      className="fixed inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] z-[70] mx-auto flex w-[min(92vw,420px)] items-center gap-3 rounded-xl border border-border bg-card p-3 shadow-lg"
    >
      <RefreshCw className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
      <p className="flex-1 text-sm text-foreground">Nova versão do Brizu pronta.</p>
      <Button size="sm" onClick={() => window.location.reload()}>
        Atualizar
      </Button>
    </div>
  );
}
