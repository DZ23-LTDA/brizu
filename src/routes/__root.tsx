import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";
import { isCurrentHostCanonical } from "../lib/canonical-host";
import { Toaster } from "@/components/ui/sonner";
import { PwaShell } from "@/components/pwa/PwaShell";
import { NativeShell } from "@/components/mobile/native-shell";
import { FloatingWhatsApp } from "@/components/public/FloatingWhatsApp";
import { ThemeProvider } from "@/components/theme-provider";
import { logger } from "@/lib/logger";
import { recoverFailedRoute } from "@/lib/route-error-recovery";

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
            Voltar para Início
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
          <Button onClick={() => (window.location.href = "/")}>Ir para Início</Button>
        </div>
      </div>
    </div>
  );
}

import { Button } from "@/components/ui/button";

/** Hosts que podem abrir o app por deep link — espelha `allowNavigation` do capacitor.config. */
const NATIVE_ALLOWED_HOSTS = ["brizu.com.br"];

export const Route = createRootRouteWithContext<{
  queryClient: QueryClient;
}>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { title: "Brizu — Gestão Inteligente para Beleza e Bem-estar" },
      {
        name: "description",
        content:
          "A plataforma de gestão completa para negócios de beleza, estética, bem-estar, fitness e cursos: agenda online, financeiro, CRM com IA Sofia, WhatsApp marketing e fidelidade.",
      },
      { name: "author", content: "Brizu" },
      { property: "og:site_name", content: "Brizu" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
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
          (typeof process !== "undefined" ? process.env["SUPABASE_URL"] : undefined);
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
       */
      {
        rel: "preload",
        href: "/fonts/inter-latin.woff2",
        as: "font",
        type: "font/woff2",
        crossOrigin: "anonymous",
      },
      {
        rel: "preload",
        href: "/fonts/sora-latin.woff2",
        as: "font",
        type: "font/woff2",
        crossOrigin: "anonymous",
      },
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
          GA4_ENABLED=NO — desligado de propósito, por dois motivos medidos:
          (1) não existe mecanismo de consentimento em lugar nenhum do produto, e
              carregar analytics sem consentimento é problema de LGPD, não de código;
          (2) do jeito que estava, ele não media NADA: a CSP deste mesmo servidor
              não libera www.google.com/g/collect nem googletagmanager.com/td em
              connect-src, então todo beacon do gtag era bloqueado pelo navegador
              (visto ao vivo: "Fetch API cannot load https://www.google.com/g/collect").
              Sobrava o custo de carregar o script e os cookies, sem o dado.
          Religar exige, nesta ordem: banner de consentimento -> só então liberar os
          hosts do GA em connect-src -> só então reinserir este bloco.
        */}
        <link rel="preconnect" href="https://www.transparenttextures.com" />

        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                try {
                  var theme = localStorage.getItem('vite-ui-theme') || 'dark';
                  if (theme === 'system') {
                    theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
                  }
                  document.documentElement.classList.add(theme);
                } catch (e) {}
              })();
            `,
          }}
        />
      </head>
      <body className="min-h-screen pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
        {/* ============================================================
        # LOVABLE — AUDITORIA FINAL END-TO-END DO PRODUTO
        # DZ23 BARBER
        # ============================================================
        
        MISSÃO: GOOGLE CALENDAR ZERO-CONFIG UI.
        GATES OBRIGATÓRIOS: CLEAN ROOM, BROWSER QA, REGRESSION, MULTITENANT, SECRETS.
        
        ESTADO: UX DE GOOGLE AGENDA HIGIENIZADA (ZERO-CONFIG).
        PROIBIDO: EXPOR CLIENT_ID/SECRET OU API KEYS AO USUÁRIO FINAL.
        
        STATUS: AUDIT_IN_PROGRESS (GOOGLE_UX_HARDENED)
        ============================================================ */}
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider defaultTheme="dark">
        <NonCanonicalHostGuard />
        <Outlet />
        <Toaster richColors position="top-right" />
        <PwaShell />
        <NativeShell allowedHosts={NATIVE_ALLOWED_HOSTS} />
        <FloatingWhatsApp />
      </ThemeProvider>
    </QueryClientProvider>
  );
}
