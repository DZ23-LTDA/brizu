import { X } from "lucide-react";
import { useState, useEffect } from "react";
import { MARCA } from "@/lib/marca";
import { LogoMarca } from "@/components/logo-marca";
import { useRouterState } from "@tanstack/react-router";
import { emRotaDeVitrine } from "@/lib/vitrine-isolada";
import { cn } from "@/lib/utils";
import { ALVO_TOQUE } from "@/lib/ui/alvo-toque";

/** Rotas de `/app`, onde a barra de abas fica presa no rodapé. */
function emContaDoCliente(rotas: readonly string[]): boolean {
  return rotas.some((id) => id === "/_authenticated/app" || id.startsWith("/_authenticated/app/"));
}

/**
 * Painéis internos (dona, equipe, plataforma): quem está lá dentro já é cliente do Brizu e tem o
 * suporte no próprio painel; o botão do WhatsApp ali só cobre conteúdo. Decisão da dona.
 */
const PREFIXOS_DO_PAINEL = [
  "/_authenticated/admin",
  "/_authenticated/professional",
  "/_authenticated/platform",
] as const;

export function emPainelInterno(rotas: readonly string[]): boolean {
  return rotas.some((id) =>
    PREFIXOS_DO_PAINEL.some((prefixo) => id === prefixo || id.startsWith(`${prefixo}/`)),
  );
}

/** Tempo da transição de saída do balão (a mesma de `duration-200`). */
const SAIDA_DO_BALAO_MS = 200;

export function FloatingWhatsApp() {
  // vitrine isolada (G1): na página da loja o contato é o da loja, não o suporte do Brizu
  const naVitrine = useRouterState({
    select: (s) => emRotaDeVitrine(s.matches.map((m) => m.routeId)),
  });
  const noPainel = useRouterState({
    select: (s) => emPainelInterno(s.matches.map((m) => m.routeId)),
  });
  if (naVitrine || noPainel) return null;
  return <BotaoDeSuporte />;
}

function BotaoDeSuporte() {
  const [isVisible, setIsVisible] = useState(false);
  const [showTooltip, setShowTooltip] = useState(false);
  // saindo: o balão ainda está na tela, fazendo a transição de saída
  const [saindo, setSaindo] = useState(false);
  useEffect(() => {
    if (!saindo) return;
    const timer = setTimeout(() => setShowTooltip(false), SAIDA_DO_BALAO_MS);
    return () => clearTimeout(timer);
  }, [saindo]);
  const fecharBalao = () => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) setShowTooltip(false);
    else setSaindo(true);
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      setIsVisible(true);
      setTimeout(() => setShowTooltip(true), 2000);
    }, 3000);
    return () => clearTimeout(timer);
  }, []);

  const phoneNumber = MARCA.whatsappSuporte;
  const message = "Olá! Vim pelo site Brizu e gostaria de atendimento. [origem:BRIZU]";
  const url = `https://wa.me/${phoneNumber}?text=${encodeURIComponent(message)}`;

  // a conta do cliente tem barra de abas fixa no rodapé: o botão sobe acima dela em
  // qualquer largura, senão cobre a aba "Perfil"
  const comBarraDeAbas = useRouterState({
    select: (s) => emContaDoCliente(s.matches.map((m) => m.routeId)),
  });

  return (
    <aside aria-label="Suporte ao cliente">
      <div
        className={cn(
          "fixed right-[calc(1.5rem+env(safe-area-inset-right))] z-[60] flex flex-col items-end gap-4 pointer-events-none",
          // a área segura do iPhone (barra de início) soma-se a cada posição
          comBarraDeAbas
            ? "bottom-[calc(6rem+env(safe-area-inset-bottom))]"
            : "bottom-[calc(1.5rem+env(safe-area-inset-bottom))] md:bottom-[calc(8rem+env(safe-area-inset-bottom))] lg:bottom-[calc(1.5rem+env(safe-area-inset-bottom))]",
        )}
      >
        {isVisible && showTooltip && (
          <div
            data-saindo={saindo}
            className="animate-in fade-in motion-safe:slide-in-from-right-5 motion-safe:zoom-in-95 transition duration-200 data-[saindo=true]:pointer-events-none data-[saindo=true]:opacity-0 motion-safe:data-[saindo=true]:translate-x-5 motion-safe:data-[saindo=true]:scale-95 pointer-events-auto hidden bg-card rounded-2xl p-4 shadow-2xl border border-border max-w-[240px] relative mb-2 sm:block"
          >
            <button
              onClick={fecharBalao}
              className={cn(
                "absolute -top-2 -right-2 h-6 w-6 rounded-full bg-surface border border-border flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors focus:outline-none focus:ring-2 focus:ring-gold",
                // 24 px de propósito; em tela de toque a área que recebe o toque é de 44 px
                ALVO_TOQUE,
              )}
              aria-label="Fechar aviso de suporte"
            >
              <X className="h-3 w-3" />
            </button>
            <div className="text-xs font-bold text-status-sucesso-fg mb-1">Suporte Online</div>
            <div className="text-sm font-medium text-card-foreground leading-tight">
              Olá! Tem alguma dúvida sobre a plataforma? Fale comigo agora.
            </div>
          </div>
        )}

        {isVisible && (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="animate-in fade-in motion-safe:slide-in-from-bottom-5 motion-safe:zoom-in-50 motion-safe:hover:scale-110 motion-safe:active:scale-90 pointer-events-auto h-16 w-16 bg-white border border-black/5 rounded-full flex items-center justify-center shadow-2xl transition relative group"
            aria-label="Falar conosco no WhatsApp"
          >
            <LogoMarca marca="whatsapp" className="h-9 w-9" />
            <span
              className="absolute inset-0 rounded-full bg-whatsapp animate-ping opacity-20 group-hover:hidden motion-reduce:hidden"
              aria-hidden="true"
            />
          </a>
        )}
      </div>
    </aside>
  );
}
