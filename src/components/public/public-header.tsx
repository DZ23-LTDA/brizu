import { Link, useRouterState } from "@tanstack/react-router";
import { PularParaConteudo } from "@/components/pular-para-conteudo";
import { Menu, X, Moon, Sun } from "lucide-react";
import { useState, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useTheme } from "@/components/theme-context";
import { useHydrated } from "@/hooks/use-hydrated";
import { BrizuLogo, BrizuWordmark } from "@/components/ui/BrandIdentity";
import { ALVO_TOQUE_RELATIVO } from "@/lib/ui/alvo-toque";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { AudienceSwitch } from "./audience-switch";

const NAV_LINKS = [
  { to: "/funcionalidades", label: "Funcionalidades" },
  { to: "/planos", label: "Planos" },
  { to: "/blog", label: "Blog" },
  { to: "/sobre", label: "Sobre" },
  { to: "/faq", label: "FAQ" },
] as const;

export function PublicHeader() {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const { theme, setTheme } = useTheme();
  const mobileMenuRef = useRef<HTMLDivElement>(null);
  const cabecalhoRef = useRef<HTMLElement>(null);
  // a mesma regra da faixa de público (aba ativa): vem da rota, então o HTML do servidor já
  // sai com o subtítulo certo
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const ladoDoCliente = pathname.startsWith(CURRENT_VERTICAL.clientRoute);

  /*
   * Publica a altura do cabeçalho fixo em `--altura-cabecalho` (proposta Hallmark,
   * item 12): quem está embaixo dele reserva exatamente esse espaço, e não um número
   * fixo que deixava "Etapa N de 6" escondida. A altura do cabeçalho não muda ao rolar
   * (só o fundo muda), então a medida acompanha sempre, inclusive giro de tela e zoom.
   */
  useEffect(() => {
    const el = cabecalhoRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const publicar = () =>
      document.documentElement.style.setProperty(
        "--altura-cabecalho",
        `${Math.ceil(el.getBoundingClientRect().height)}px`,
      );
    publicar();
    const obs = new ResizeObserver(publicar);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // ao sair das páginas públicas, a medida deixa de valer para o resto do app
  useEffect(
    () => () => {
      document.documentElement.style.removeProperty("--altura-cabecalho");
    },
    [],
  );

  useEffect(() => {
    const handleScroll = () => setScrolled(window.scrollY > 20);
    window.addEventListener("scroll", handleScroll);
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  useEffect(() => {
    if (!open) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  }, [open]);

  const hydrated = useHydrated();
  const isDark =
    theme === "dark" ||
    (theme === "system" && hydrated && window.matchMedia("(prefers-color-scheme: dark)").matches);

  return (
    <header
      ref={cabecalhoRef}
      // marca as páginas públicas para o CSS (quebra do texto corrido em styles.css)
      data-cabecalho-publico=""
      className={cn(
        "fixed top-[env(safe-area-inset-top)] z-50 w-full transition-[color,background-color,border-color,box-shadow,opacity,transform] duration-300",
        scrolled
          ? "bg-background/80 backdrop-blur-md border-b border-border py-3"
          : // fundo próprio desde o topo: transparente, o texto escuro do tema claro
            // ficava sobre a foto escura do topo e sumia (revisão de contraste)
            "bg-background/95 backdrop-blur-md border-b border-border/60 py-3",
      )}
    >
      <PularParaConteudo />
      <AudienceSwitch className={cn("mb-2", scrolled ? "bg-transparent" : "bg-black/5")} />

      <div className="mx-auto flex max-w-7xl items-center justify-between px-4">
        <Link to="/" className={cn("flex items-center gap-3 group", ALVO_TOQUE_RELATIVO)}>
          {/* O nome do link sai do conteúdo (WCAG 2.5.3): o texto visível mais
              "Início". No celular o texto fica escondido e "Brizu" vem daqui. */}
          <span className="sr-only sm:hidden">Brizu</span>
          <BrizuLogo
            size={42}
            className="shadow-lg shadow-black/10 transition-transform duration-300 group-hover:scale-[1.03]"
          />
          <div className="hidden sm:flex flex-col gap-0.5 leading-none">
            {/* A11Y-003: o tom vinha do SCROLL, não da superfície — no tema claro o
                "DZ23" saía branco sobre fundo claro (1,03:1, invisível).
                `light` usa text-foreground, que acompanha o tema. */}
            <BrizuWordmark size="sm" tone="light" />
            {/* G3: diz o que o Brizu faz, sem termo vago */}
            <span className="hidden whitespace-nowrap font-sans text-xs font-bold text-gold-ink md:block">
              {ladoDoCliente
                ? "Agendamento rápido, sem complicação"
                : "Agenda e gestão sem complicação"}
            </span>
          </div>
          <span className="sr-only">— Início</span>
        </Link>

        <nav className="hidden lg:flex items-center gap-1 bg-surface/50 p-1 rounded-full border border-border/50">
          {NAV_LINKS.map((l) => (
            <Link
              key={l.to}
              to={l.to}
              preload="intent"
              className="rounded-full px-4 py-2 any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center text-xs font-bold text-muted-foreground hover:text-foreground hover:bg-background/80 transition-[color,background-color,border-color,box-shadow,opacity,transform]"
              activeProps={{ className: "text-foreground bg-background shadow-sm" }}
            >
              {l.label}
            </Link>
          ))}
        </nav>

        <div className="flex items-center gap-3">
          <button
            onClick={() => setTheme(isDark ? "light" : "dark")}
            className="hidden sm:flex h-9 w-9 any-pointer-coarse:h-11 any-pointer-coarse:w-11 items-center justify-center rounded-full border border-border/50 text-muted-foreground hover:text-gold-ink hover:border-gold transition-colors"
            aria-label={isDark ? "Mudar para modo claro" : "Mudar para modo escuro"}
          >
            {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          <Link
            to="/login"
            preload="intent"
            className="hidden sm:flex h-9 any-pointer-coarse:h-11 items-center px-4 text-xs font-bold text-muted-foreground hover:text-foreground"
          >
            Entrar
          </Link>

          <Button
            asChild
            className="hidden h-10 any-pointer-coarse:h-11 rounded-full bg-gold hover:bg-gold/90 text-gold-foreground px-6 text-xs font-bold shadow-lg shadow-gold/20 sm:inline-flex"
          >
            {/*
             * "Teste Grátis" TEM DE LEVAR AO CADASTRO, NÃO A /planos.
             *
             * Antes apontava para `/planos`. Em qualquer outra página isso funcionava
             * como funil (ver preços -> escolher), mas ** na própria `/planos` o
             * cabeçalho renderizava um link para a página em que o usuário já estava **
             * -- medido em produção: o CTA principal da página de planos era um link
             * circular que não levava a lugar nenhum.
             *
             * O cadastro real vive em `/login` (modo `isSignup`, ativado pelo botão
             * "Cadastre sua barbearia"), e é para lá que o CTA agora leva. Quem quiser
             * comparar preços antes continua com o item "Planos" da navegação.
             */}
            <Link to="/login" search={{ cadastro: true }} preload="intent">
              Teste Grátis
            </Link>
          </Button>

          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="lg:hidden inline-flex h-10 w-10 any-pointer-coarse:h-11 any-pointer-coarse:w-11 items-center justify-center rounded-full border border-border/50 text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            aria-label={open ? "Fechar menu de navegação" : "Abrir menu de navegação"}
            aria-expanded={open}
            aria-controls="mobile-navigation"
          >
            {open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {open && (
        <div
          id="mobile-navigation"
          ref={mobileMenuRef}
          className="lg:hidden absolute inset-x-0 top-full h-[calc(100dvh-100%)] overflow-y-auto z-40 bg-background/95 backdrop-blur-xl animate-in fade-in slide-in-from-top-4 duration-300"
        >
          <nav className="flex flex-col gap-4 p-8">
            <Link
              to="/sou-cliente"
              onClick={() => setOpen(false)}
              className="text-2xl font-black tracking-tighter text-gold-ink mb-4 any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center"
            >
              Agendar agora
            </Link>
            {NAV_LINKS.map((l) => (
              <Link
                key={l.to}
                to={l.to}
                onClick={() => setOpen(false)}
                className="text-2xl font-black tracking-tighter text-muted-foreground hover:text-gold-ink any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center"
              >
                {l.label}
              </Link>
            ))}
            <div className="h-px bg-border my-4" aria-hidden="true" />
            {/* Mesmo CTA do topo (que some no celular): abre direto o cadastro. */}
            <Link
              to="/login"
              search={{ cadastro: true }}
              onClick={() => setOpen(false)}
              className="text-lg font-bold text-gold-ink any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center"
            >
              Teste Grátis
            </Link>
            <Link
              to="/login"
              onClick={() => setOpen(false)}
              className="text-lg font-bold text-muted-foreground any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center"
            >
              Entrar no sistema
            </Link>
            <div className="flex items-center gap-4 mt-4">
              <button
                onClick={() => setTheme(isDark ? "light" : "dark")}
                className="flex items-center gap-2 text-sm text-muted-foreground any-pointer-coarse:min-h-11"
              >
                {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                {isDark ? "Modo Claro" : "Modo Escuro"}
              </button>
            </div>
          </nav>
        </div>
      )}
    </header>
  );
}
