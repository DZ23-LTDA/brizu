import { X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { MARCA } from "@/lib/infra/marca";
import { MascoteSofia } from "@/components/public/MascoteSofia";
import { usePoseDaMascote } from "@/components/public/use-pose-da-mascote";
import { Button } from "@/components/ui/button";
import { Link, useRouterState } from "@tanstack/react-router";
import { emRotaDeVitrine } from "@/lib/loja/vitrine-isolada";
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

/** Tempo da transição de saída do cartão (a mesma de `duration-200`). */
const SAIDA_DO_BALAO_MS = 200;
/** De `sm` para cima o cartão se abre sozinho, como convite; no celular, só quando a pessoa pede. */
const TELA_COM_ESPACO = "(min-width: 640px)";
const ID_DO_CARTAO = "cartao-da-sofia";
const ID_DO_TITULO = "cartao-da-sofia-titulo";
const FOCO_VISIVEL =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * O que a mascote lembra vale até a aba fechar: fica na sessão do navegador, sem cookie.
 * - escondida: a pessoa pediu "Esconder a Sofia";
 * - convite: o cartão já se abriu nesta sessão (sozinho ou pela pessoa) e não se abre sozinho de novo.
 */
const CHAVE_ESCONDIDA = "brizu-sofia-escondida";
const CHAVE_CONVITE = "brizu-sofia-convite";
function lerDaSessao(chave: string): boolean {
  try {
    return window.sessionStorage.getItem(chave) === "1";
  } catch {
    return false;
  }
}
function guardarNaSessao(chave: string, valor: boolean): void {
  try {
    if (valor) window.sessionStorage.setItem(chave, "1");
    else window.sessionStorage.removeItem(chave);
  } catch {
    // armazenamento bloqueado (modo privado, política do navegador): a escolha vale só nesta tela
  }
}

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
  const [aberto, setAberto] = useState(false);
  // saindo: o cartão ainda está na tela, fazendo a transição de saída
  const [saindo, setSaindo] = useState(false);
  const [escondida, setEscondida] = useState(false);
  const mascote = usePoseDaMascote();

  const raiz = useRef<HTMLElement>(null);
  const botaoDaMascote = useRef<HTMLButtonElement>(null);
  const botaoDeMostrar = useRef<HTMLButtonElement>(null);
  /**
   * A pessoa já abriu, fechou ou escondeu, ou o cartão já se abriu nesta sessão: o convite
   * automático não passa por cima da escolha nem se repete a cada página.
   */
  const pessoaDecidiu = useRef(false);
  /** Esconder e mostrar trocam o botão que está na tela: o foco vai para o que ficou. */
  const focoDepoisDaTroca = useRef(false);

  useEffect(() => {
    if (lerDaSessao(CHAVE_CONVITE)) pessoaDecidiu.current = true;
    if (!lerDaSessao(CHAVE_ESCONDIDA)) return;
    pessoaDecidiu.current = true;
    setEscondida(true);
  }, []);

  useEffect(() => {
    if (!focoDepoisDaTroca.current) return;
    focoDepoisDaTroca.current = false;
    (escondida ? botaoDeMostrar : botaoDaMascote).current?.focus();
  }, [escondida]);

  /** O controle que tinha o foco vai sumir com o cartão: o foco volta para a mascote. */
  const devolverFoco = useCallback(() => {
    const comFoco = document.activeElement;
    if (comFoco && document.getElementById(ID_DO_CARTAO)?.contains(comFoco)) {
      botaoDaMascote.current?.focus();
    }
  }, []);
  const fecharNaHora = useCallback(() => {
    pessoaDecidiu.current = true;
    devolverFoco();
    setAberto(false);
    setSaindo(false);
  }, [devolverFoco]);

  useEffect(() => {
    if (!saindo) return;
    const timer = setTimeout(() => {
      setAberto(false);
      setSaindo(false);
    }, SAIDA_DO_BALAO_MS);
    return () => clearTimeout(timer);
  }, [saindo]);
  const fecharBalao = () => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) fecharNaHora();
    else {
      pessoaDecidiu.current = true;
      devolverFoco();
      setSaindo(true);
    }
  };
  const alternar = () => {
    if (aberto && !saindo) {
      fecharBalao();
      return;
    }
    // fechado, ou saindo (a pessoa se arrependeu no meio da transição): abre
    pessoaDecidiu.current = true;
    guardarNaSessao(CHAVE_CONVITE, true);
    setSaindo(false);
    setAberto(true);
    mascote.aoAbrir();
  };
  const esconder = () => {
    pessoaDecidiu.current = true;
    focoDepoisDaTroca.current = true;
    guardarNaSessao(CHAVE_ESCONDIDA, true);
    setAberto(false);
    setSaindo(false);
    setEscondida(true);
  };
  const mostrar = () => {
    focoDepoisDaTroca.current = true;
    guardarNaSessao(CHAVE_ESCONDIDA, false);
    setEscondida(false);
  };

  // Esc e o toque fora fecham o cartão, como em qualquer aviso que não prende a pessoa
  useEffect(() => {
    if (!aberto) return;
    const aoTeclar = (e: KeyboardEvent) => {
      // um diálogo ou menu aberto que já tratou o Esc não fecha o cartão junto
      if (e.key === "Escape" && !e.defaultPrevented) fecharNaHora();
    };
    const aoApontar = (e: PointerEvent) => {
      if (e.target instanceof Node && !raiz.current?.contains(e.target)) fecharNaHora();
    };
    window.addEventListener("keydown", aoTeclar);
    document.addEventListener("pointerdown", aoApontar);
    return () => {
      window.removeEventListener("keydown", aoTeclar);
      document.removeEventListener("pointerdown", aoApontar);
    };
  }, [aberto, fecharNaHora]);

  useEffect(() => {
    let convite: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      setIsVisible(true);
      convite = setTimeout(() => {
        if (pessoaDecidiu.current || !window.matchMedia?.(TELA_COM_ESPACO).matches) return;
        guardarNaSessao(CHAVE_CONVITE, true);
        setAberto(true);
      }, 2000);
    }, 3000);
    return () => {
      clearTimeout(timer);
      clearTimeout(convite);
    };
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
    <aside ref={raiz} aria-label="Suporte ao cliente">
      <div
        className={cn(
          // A caixa fixa tem o tamanho da mascote e NÃO cresce quando o cartão abre: o cartão fica
          // fora do fluxo, em absoluto, acima dela. Antes a caixa era uma coluna que crescia de
          // 84x112 para 288x359 quando o convite abria sozinho aos 5 s, e o navegador contava a
          // mascote, já pintada, como deslocada (CLS 0,0172 na home e no /planos a 1280 px).
          // A mascote vem antes do cartão no código (Tab segue dela para ele) e abaixo dele na tela.
          "fixed right-[calc(1.5rem+env(safe-area-inset-right))] z-[60] pointer-events-none",
          // a área segura do iPhone (barra de início) soma-se a cada posição
          comBarraDeAbas
            ? "bottom-[calc(6rem+env(safe-area-inset-bottom))]"
            : "bottom-[calc(1.5rem+env(safe-area-inset-bottom))] md:bottom-[calc(8rem+env(safe-area-inset-bottom))] lg:bottom-[calc(1.5rem+env(safe-area-inset-bottom))]",
        )}
      >
        {isVisible && escondida && (
          <button
            ref={botaoDeMostrar}
            type="button"
            onClick={mostrar}
            aria-label="Mostrar a Sofia"
            className={cn(
              // block: a caixa fixa deixou de ser flex; em linha, o botão ganharia a folga da
              // linha de texto por baixo e subiria alguns px
              "pointer-events-auto block h-11 w-11 overflow-hidden rounded-full border border-border bg-card shadow-lg",
              FOCO_VISIVEL,
            )}
          >
            <img
              src="/sofia/parada.webp"
              alt=""
              width={240}
              height={320}
              className="h-full w-full object-cover object-top"
            />
          </button>
        )}

        {isVisible && !escondida && (
          <button
            ref={botaoDaMascote}
            type="button"
            aria-label="Sofia, suporte do Brizu"
            aria-expanded={aberto && !saindo}
            aria-controls={aberto ? ID_DO_CARTAO : undefined}
            onClick={alternar}
            onPointerEnter={mascote.aoChegar}
            onFocus={mascote.aoChegar}
            className={cn(
              "animate-in fade-in motion-safe:slide-in-from-bottom-5 motion-safe:zoom-in-50 motion-safe:hover:scale-105 motion-safe:active:scale-95 pointer-events-auto block rounded-2xl transition",
              FOCO_VISIVEL,
              // no /app o fim da página só reserva a folga de 64 px acima da barra de abas
              comBarraDeAbas ? "h-16 w-12" : "h-20 w-[3.75rem] sm:h-28 sm:w-[5.25rem]",
            )}
          >
            <MascoteSofia
              pose={mascote.pose}
              aoTerminar={mascote.aoTerminar}
              aoFalhar={mascote.aoFalhar}
            />
          </button>
        )}

        {isVisible && !escondida && aberto && (
          <div
            data-saindo={saindo}
            className="animate-in fade-in motion-safe:slide-in-from-right-5 motion-safe:zoom-in-95 transition duration-200 data-[saindo=true]:pointer-events-none data-[saindo=true]:opacity-0 motion-safe:data-[saindo=true]:translate-x-5 motion-safe:data-[saindo=true]:scale-95 pointer-events-auto bg-card rounded-2xl p-4 shadow-2xl border border-border w-72 max-w-[calc(100vw-3rem-env(safe-area-inset-left)-env(safe-area-inset-right))] absolute bottom-full right-0 mb-4"
            id={ID_DO_CARTAO}
            role="group"
            aria-labelledby={ID_DO_TITULO}
          >
            <button
              type="button"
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
            <div id={ID_DO_TITULO} className="text-xs font-bold text-status-sucesso-fg mb-1">
              Sofia · Suporte do Brizu
            </div>
            <p className="text-sm font-medium text-card-foreground leading-tight">
              Oi! Sou a Sofia. Ficou com alguma dúvida? Fale com a gente no WhatsApp.
            </p>
            <div className="mt-3 flex flex-col gap-2">
              <Button asChild size="sm">
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Falar no WhatsApp (abre em nova aba)"
                  onPointerEnter={mascote.aoIndicar}
                  onFocus={mascote.aoIndicar}
                >
                  Falar no WhatsApp
                </a>
              </Button>
              <Button asChild variant="outline" size="sm">
                <Link to="/ajuda" onClick={fecharNaHora}>
                  Central de ajuda
                </Link>
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={esconder}>
                Esconder a Sofia
              </Button>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
