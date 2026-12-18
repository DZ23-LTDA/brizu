import { SCRIPT_MARCA_APP_NATIVO } from "@/lib/infra/app-nativo";
import {
  SCRIPT_FONTES_ADIADAS,
  ATRIBUTO_FONTES,
  VALOR_ADIADAS,
  agendarReservaDasFontes,
  carregarFontesAdiadas,
  rotaComFontesAdiadas,
  soltarFontesForaDaRota,
} from "@/lib/fontes-adiadas";
import { lerAmbientePublico } from "@/lib/config/publico";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  useRouterState,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import "../styles.css";
import { reportLovableError } from "../lib/infra/lovable-error-reporting";
import { isCurrentHostCanonical } from "../lib/infra/canonical-host";
import { AvisosSobDemanda } from "@/components/avisos-sob-demanda";
import { PwaShell } from "@/components/pwa/PwaShell";
import { AvisoNovaVersao } from "@/components/pwa/AvisoNovaVersao";
import { AvisoSemConexao } from "@/components/pwa/AvisoSemConexao";
import { COR_DA_BARRA } from "@/lib/comum/tema-cor";
import { NativeShell } from "@/components/mobile/native-shell";
import { FloatingWhatsApp } from "@/components/public/FloatingWhatsApp";
import { AvisoCookies } from "@/components/public/aviso-cookies";
import { ThemeProvider } from "@/components/theme-provider";
import { logger } from "@/lib/infra/logger";
import { recoverFailedRoute } from "@/lib/infra/route-error-recovery";

/**
 * Injeta <meta name="robots" content="noindex,nofollow"> quando o host
 * atual não é canônico (lovable.app, preview, localhost, etc.).
 * Garante que apenas brizu.com.br seja indexado.
 */
function NonCanonicalHostGuard() {
  useEffect(() => {
    if (typeof document === "undefined") return;
    const META_ID = "robots-noncanonical-guard";
    const existing = document.getElementById(META_ID);
    if (isCurrentHostCanonical()) {
      if (existing) existing.remove();
      return;
    }
    if (!existing) {
      const meta = document.createElement("meta");
      meta.id = META_ID;
      meta.name = "robots";
      meta.content = "noindex,nofollow";
      document.head.appendChild(meta);
    }
  }, []);
  return null;
}

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <Link
          to="/"
          aria-label="Brizu: ir para o início"
          className="mb-6 inline-flex items-center gap-2 any-pointer-coarse:min-h-11"
        >
          <BrizuLogo size={40} />
          <BrizuWordmark size="md" tone="light" />
        </Link>
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Página não encontrada</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          A página que você está procurando não existe ou foi movida.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Voltar para o início
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  logger.error("Root Boundary Error", error);
  const router = useRouter();
  useEffect(() => {
    const normalizedError =
      error instanceof Error
        ? error
        : new Error("Ocorreu um erro inesperado ao carregar a página.");
    reportLovableError(normalizedError, { boundary: "tanstack_root_error_component" });
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <Link
          to="/"
          aria-label="Brizu: ir para o início"
          className="mb-6 inline-flex items-center gap-2 any-pointer-coarse:min-h-11"
        >
          <BrizuLogo size={40} />
          <BrizuWordmark size="md" tone="light" />
        </Link>
        <h1 className="text-xl font-semibold tracking-tight text-foreground">Algo deu errado</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Não foi possível carregar esta página agora. Tente novamente em instantes.
        </p>
        <div className="mt-6 flex justify-center gap-4">
          <Button
            variant="outline"
            onClick={() => {
              void recoverFailedRoute({ invalidate: () => router.invalidate(), reset }).catch(
                (recoveryError) => logger.error("Route recovery failed", recoveryError),
              );
            }}
          >
            Tentar novamente
          </Button>
          <Button onClick={() => (window.location.href = "/")}>Ir para o início</Button>
        </div>
      </div>
    </div>
  );
}

import { Button } from "@/components/ui/button";
import { BrizuLogo, BrizuWordmark } from "@/components/ui/BrandIdentity";

/** Hosts que podem abrir o app por deep link — espelha `allowNavigation` do capacitor.config. */
const NATIVE_ALLOWED_HOSTS = ["brizu.com.br"];

export const Route = createRootRouteWithContext<{
  queryClient: QueryClient;
}>()({
  head: ({ matches }) => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      // iPhone/iPad: o app da tela inicial abre sem barra do Safari, com nome e barra de status próprios
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-title", content: "Brizu" },
      // barra de status sempre escura (texto branco): não existe barra que acompanhe o tema do app, e esta nunca fica ilegível
      { name: "apple-mobile-web-app-status-bar-style", content: "black" },
      { title: "Brizu — Gestão Inteligente para Beleza e Bem-estar" },
      {
        name: "description",
        content:
          "A plataforma de gestão completa para negócios de beleza, estética, bem-estar, fitness e cursos: agenda online, sinal via Pix, financeiro, CRM, lembretes no WhatsApp e fidelidade.",
      },
      { name: "author", content: "Brizu" },
      { property: "og:site_name", content: "Brizu" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      /*
       * PRECONNECT PARA O SUPABASE.
       *
       * Sem isto, a primeira conexão do navegador ao host do Supabase acontece no
       * instante do login — e custa **3,5 s** (DNS + TCP + TLS). Medido:
       *   sem preconnect ... primeiro request ao Supabase = 3.583 ms
       *   com preconnect ... primeiro request ao Supabase =   197 ms
       * (A/B na mesma máquina, mesma página de login, mesmo endpoint.)
       *
       * O handshake é caro porque o navegador tenta IPv6 antes de cair para IPv4;
       * o curl no mesmo host leva ~200 ms. O crossorigin é obrigatório: o cliente
       * do Supabase usa CORS, então a conexão especulativa precisa ser anônima —
       * sem ele o navegador abre uma conexão que não pode ser reaproveitada.
       */
      // A URL vem do ambiente com o mesmo fallback do integrations/supabase/client.ts.
      // NÃO hardcodar: o host muda entre produção, teste e dev, e um preconnect para o
      // host errado abre uma conexão que nunca é reaproveitada.
      ...(() => {
        const url =
          (import.meta.env["VITE_SUPABASE_URL"] as string | undefined) ||
          lerAmbientePublico("SUPABASE_URL");
        if (!url) return [];
        return [
          { rel: "preconnect", href: url, crossOrigin: "anonymous" as const },
          { rel: "dns-prefetch", href: url },
        ];
      })(),
      /*
       * TIPOGRAFIA: `--font-display: "Sora"` e `--font-sans: "Inter"` estavam
       * declaradas em styles.css e NENHUMA das duas era carregada — sem
       * `@font-face`, sem `@import` e sem link no head. O navegador caía direto
       * no `ui-sans-serif` do fallback, então a tipografia que define a marca
       * simplesmente não aparecia, enquanto o DZ23 Beleza a exibia corretamente.
       * Mesmos pesos e mesma estratégia (`display=swap`) usados no Beleza, para
       * que os dois produtos convirjam de fato.
       * No /agendar o preload sai: lá as fontes entram depois da hidratação
       * (src/lib/fontes-adiadas.ts), para não disputar a banda com o JavaScript.
       */
      ...(matches.some((m) => rotaComFontesAdiadas(m.pathname))
        ? []
        : (["/fonts/inter-latin.woff2", "/fonts/sora-latin.woff2"] as const).map((href) => ({
            rel: "preload",
            href,
            as: "font",
            type: "font/woff2",
            crossOrigin: "anonymous" as const,
          }))),
      // PWA-001: estes quatro href apontavam para arquivos que NÃO existem em
      // public/ (apple-touch-icon.png, favicon-32x32.png, favicon-16x16.png,
      // site.webmanifest) — 404 em toda página: sem ícone na tela inicial do iOS
      // e manifesto inválido até o PwaShell trocar o link em runtime.
      // Agora apontam para os assets gerados da LOGO OFICIAL.
      { rel: "apple-touch-icon", sizes: "180x180", href: "/brand/apple-touch-icon.png" },
      { rel: "icon", type: "image/png", sizes: "192x192", href: "/brand/icon-192.png" },
      { rel: "icon", href: "/favicon.ico", sizes: "32x32" },
      { rel: "manifest", href: "/manifest-site.json" },
      // SEM canonical global aqui: um `rel=canonical` fixo na home era herdado
      // por TODA página, colidindo com o canonical próprio de cada rota (dois
      // `rel=canonical` conflitantes na mesma página). Cada rota pública declara
      // o seu — via seoMeta ou no próprio head.
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    // O script inline abaixo aplica a classe de tema antes da hidratação para
    // evitar flash. Isso altera o <html> renderizado no servidor, então o aviso
    // de mismatch precisa ser suprimido apenas neste nó.
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        <HeadContent />
        {/*
          Google Tag Manager: NÃO entra aqui no <head>. Ele só é carregado depois
          que a pessoa aceita os cookies (src/components/public/aviso-cookies.tsx
          + src/lib/conta/consentimento.ts), e só no site oficial. Os hosts do Google
          que ele usa estão liberados na CSP em src/server.ts.
        */}

        {/* app nativo: marca <html data-app-nativo> antes da primeira pintura (src/lib/infra/app-nativo.ts) */}
        <script dangerouslySetInnerHTML={{ __html: SCRIPT_MARCA_APP_NATIVO }} />
        {/* /agendar: fontes da marca depois da hidratação, marca <html data-fontes> antes da primeira pintura (src/lib/fontes-adiadas.ts) */}
        <script dangerouslySetInnerHTML={{ __html: SCRIPT_FONTES_ADIADAS }} />
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                var theme = 'dark';
                try {
                  var salvo = localStorage.getItem('vite-ui-theme');
                  if (salvo === 'light' || salvo === 'dark') theme = salvo;
                  else if (salvo === 'system') {
                    theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
                  }
                } catch (e) {}
                document.documentElement.classList.add(theme);
                document.documentElement.setAttribute('data-theme', theme);
                // cor da barra do sistema: criada aqui (o servidor não sabe o tema) antes da primeira pintura
                var marca = document.querySelector('meta[name="theme-color"]');
                if (!marca) {
                  marca = document.createElement('meta');
                  marca.setAttribute('name', 'theme-color');
                  document.head.appendChild(marca);
                }
                marca.setAttribute('content', ${JSON.stringify(COR_DA_BARRA)}[theme]);
              })();
            `,
          }}
        />
      </head>
      <body className="min-h-screen pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
        {children}
        <Scripts />
      </body>
    </html>
  );
}

/**
 * No /agendar, quem carrega as fontes adiadas é a própria página, depois de
 * hidratar; aqui fica só o caminho de reserva (se a página não montar). Numa
 * navegação interna para outra página, a marca sai (src/lib/fontes-adiadas.ts).
 */
function CarregadorDeFontes() {
  const caminho = useRouterState({ select: (estado) => estado.location.pathname });
  useEffect(() => {
    if (soltarFontesForaDaRota(caminho)) return;
    if (!rotaComFontesAdiadas(caminho)) return;
    // sem a marca (segunda visita, fontes no cache), não há o que reservar
    if (document.documentElement.getAttribute(ATRIBUTO_FONTES) !== VALOR_ADIADAS) return;
    return agendarReservaDasFontes(() => void carregarFontesAdiadas());
  }, [caminho]);
  return null;
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider defaultTheme="dark">
        <NonCanonicalHostGuard />
        <CarregadorDeFontes />
        <AvisoSemConexao />
        <Outlet />
        <AvisosSobDemanda richColors position="top-right" containerAriaLabel="Avisos" />
        <PwaShell />
        <AvisoNovaVersao />
        <NativeShell allowedHosts={NATIVE_ALLOWED_HOSTS} />
        <FloatingWhatsApp />
        <AvisoCookies />
      </ThemeProvider>
    </QueryClientProvider>
  );
}
