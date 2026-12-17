import { Link, useBlocker, useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ALVO_TOQUE_RELATIVO } from "@/lib/ui/alvo-toque";
import {
  aoAbrirPreferencias,
  carregarGtm,
  desligarGtm,
  gravarConsentimento,
  lerConsentimento,
  negarMedicao,
  paginaMedida,
  type Consentimento,
} from "@/lib/conta/consentimento";

/** Endereço do destino, serializado como o roteador faria (com reserva simples). */
function enderecoDe(
  stringifySearch: (s: Record<string, unknown>) => string,
  next: { pathname: string; search: unknown },
): string {
  let busca: string;
  try {
    busca = stringifySearch(next.search as Record<string, unknown>);
  } catch {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries((next.search ?? {}) as Record<string, unknown>)) {
      if (v === undefined || v === null) continue;
      params.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
    }
    const q = params.toString();
    busca = q ? `?${q}` : "";
  }
  return `${next.pathname}${busca}`;
}

/**
 * Aviso de cookies (LGPD). Não bloqueia a página: fica no rodapé da tela até a
 * pessoa escolher. Só depois do "Aceitar" o Google Tag Manager é carregado.
 */
export function AvisoCookies() {
  const [aberto, setAberto] = useState(false);
  // Área logada (painel, app, configurações): NUNCA tem GTM. Medição só nas
  // páginas públicas, onde não há dados de clientes nem sessão em jogo.
  // Só decide depois que o roteador resolveu a rota (no primeiro instante após
  // abrir a página ele ainda não sabe se é área logada): nunca carrega o GTM
  // "no escuro".
  const rotaPronta = useRouterState({
    select: (s) => s.status === "idle" && s.matches.length > 0,
  });
  const areaLogada = useRouterState({
    select: (s) => s.matches.some((m) => m.routeId.startsWith("/_authenticated")),
  });
  const caminho = useRouterState({ select: (s) => s.location.pathname });
  const busca = useRouterState({ select: (s) => s.location.searchStr });
  const medida = !areaLogada && paginaMedida(caminho, busca);

  useEffect(() => {
    if (!rotaPronta) return;
    if (!medida) {
      // Fora das páginas institucionais (painel, agendamento, convite...)
      // NUNCA há medição. Se o GTM veio carregado de uma página institucional,
      // recarrega: é o único jeito de garantir que nada dele siga rodando. Não
      // há laço: depois de recarregar, esta página não carrega o GTM.
      if (document.getElementById("brizu-gtm")) window.location.reload();
      setAberto(false);
      return;
    }
    const escolha = lerConsentimento();
    if (escolha === "aceito") carregarGtm();
    else if (escolha === null) setAberto(true);
    return aoAbrirPreferencias(() => setAberto(true));
  }, [rotaPronta, medida]);

  // Com o GTM carregado, QUALQUER navegação interna (inclusive a busca da home,
  // que usa navigate e não link) para página fora da lista vira carregamento
  // completo ANTES de a rota mudar: o GTM nunca vê o endereço novo (TEC-10).
  const router = useRouter();
  // o predicado só DECIDE (sem efeito colateral); quem leva ao destino é o efeito
  const bloqueio = useBlocker({
    disabled: !medida,
    enableBeforeUnload: false,
    withResolver: true,
    shouldBlockFn: ({ next }) => {
      if (!document.getElementById("brizu-gtm")) return false;
      const destino = new URL(
        enderecoDe(router.options.stringifySearch, next),
        window.location.origin,
      );
      return !paginaMedida(destino.pathname, destino.search);
    },
  });
  useEffect(() => {
    if (bloqueio.status !== "blocked") return;
    // carregamento completo impedido (erro, ou nada aconteceu): desliga o GTM
    // antes de seguir, para a página nova nunca ser medida e ninguém ficar preso
    const seguirSemGtm = () => {
      desligarGtm();
      bloqueio.proceed();
    };
    try {
      window.location.assign(enderecoDe(router.options.stringifySearch, bloqueio.next));
    } catch {
      seguirSemGtm();
      return;
    }
    // se a página não saiu em 3 s, o assign virou no-op: segue sem o GTM
    const reserva = window.setTimeout(seguirSemGtm, 3000);
    return () => window.clearTimeout(reserva);
  }, [bloqueio, router]);

  // Com o GTM carregado, ir para uma página fora da lista (convite, troca de
  // senha, agendamento, painel...) é feito por carregamento COMPLETO, antes de
  // entrar nela: a página nova abre uma única vez e já sem o GTM (nada de abrir
  // e depois recarregar, o que gastaria de novo um link de uso único).
  useEffect(() => {
    if (!medida) return;
    function aoClicar(e: MouseEvent) {
      if (!document.getElementById("brizu-gtm")) return;
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
        return;
      const alvo = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!alvo || (alvo.target && alvo.target !== "_self") || alvo.hasAttribute("download"))
        return;
      const destino = new URL(alvo.href, window.location.href);
      if (destino.origin !== window.location.origin) return;
      if (paginaMedida(destino.pathname, destino.search)) return;
      e.preventDefault();
      e.stopPropagation();
      window.location.assign(destino.href);
    }
    document.addEventListener("click", aoClicar, true);
    return () => document.removeEventListener("click", aoClicar, true);
  }, [medida]);

  function escolher(valor: Consentimento) {
    gravarConsentimento(valor);
    if (valor === "aceito") carregarGtm();
    else negarMedicao();
    setAberto(false);
  }

  if (!aberto) return null;

  return (
    <section
      aria-label="Aviso de cookies"
      className="fixed inset-x-0 bottom-0 z-[60] border-t border-border bg-background/95 p-4 shadow-lg backdrop-blur supports-[backdrop-filter]:bg-background/85"
    >
      <div className="mx-auto flex max-w-5xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-foreground">
          Usamos cookies essenciais para o site funcionar e, se você permitir, cookies de análise
          para entender como o Brizu é usado.{" "}
          <Link to="/politica" className="underline underline-offset-2">
            Política de Privacidade
          </Link>
        </p>
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            onClick={() => escolher("recusado")}
            className={`rounded-md border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${ALVO_TOQUE_RELATIVO}`}
          >
            Só os essenciais
          </button>
          <button
            type="button"
            onClick={() => escolher("aceito")}
            className={`rounded-md border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${ALVO_TOQUE_RELATIVO}`}
          >
            Aceitar
          </button>
        </div>
      </div>
    </section>
  );
}
