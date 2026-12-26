import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { MarketplaceExplorer } from "@/components/marketplace/marketplace-explorer";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";

type Explorer = Parameters<typeof MarketplaceExplorer>[0];

/**
 * Corpo único das páginas do marketplace por lugar (cidade com UF, cidade,
 * UF). Cada rota só decide o loader, o head (SEO) e o que trava no filtro;
 * o layout, a trilha e o explorador vivem aqui.
 */
export function MarketplaceLocalPage({
  lugar,
  voltar,
  shops,
  ok,
  lockedCity,
  lockedUf,
  depoisDaLista,
}: {
  /** Texto do lugar no título ("Goiânia, Goiás", "Goiás"). */
  lugar: string;
  /** Rótulo do link de volta para /sou-cliente. */
  voltar: string;
  shops: Explorer["shops"];
  ok: boolean;
  lockedCity?: string;
  lockedUf?: string;
  /** Bloco depois da lista (G4: convite para indicar um salão). */
  depoisDaLista?: ReactNode;
}) {
  const vertical = CURRENT_VERTICAL;
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <PublicHeader />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
        <nav aria-label="Trilha" className="pt-8">
          <Link
            to="/sou-cliente"
            className="inline-flex items-center gap-1 text-sm font-bold text-muted-foreground hover:text-primary"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" /> {voltar}
          </Link>
        </nav>

        <header className="space-y-3 py-8">
          <h1 className="font-display text-3xl font-black uppercase tracking-tighter md:text-5xl">
            Beleza e bem-estar em <span className="text-primary">{lugar}</span>
          </h1>
          <p className="max-w-2xl text-muted-foreground">{vertical.marketplaceSubtitle}</p>
        </header>

        <h2 className="sr-only">Estabelecimentos em {lugar}</h2>
        <MarketplaceExplorer
          shops={shops}
          vertical={vertical}
          status={ok ? "ready" : "error"}
          lockedCity={lockedCity}
          lockedUf={lockedUf}
        />
        {depoisDaLista}
        <div className="py-12" />
      </main>
      <PublicFooter />
    </div>
  );
}
