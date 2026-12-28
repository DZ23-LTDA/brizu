import { Outlet, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import { Loader2, Shield } from "lucide-react";
import { useRoles, rolePath, type AppRole } from "@/hooks/use-role";
import { ContextSwitcher } from "@/components/context-switcher";
import { RolesLoadError } from "@/components/rbac/roles-load-error";
import { ID_DO_CONTEUDO } from "@/components/pular-para-conteudo";

type GuardProps = {
  allow: AppRole[];
  title: string;
  nav: { to: string; label: string }[];
  /** acima de toda tela, dentro do conteúdo */
  aviso?: ReactNode;
};

export function RoleGuardLayout({ allow, title, nav, aviso }: GuardProps) {
  const { primary, roles, loading, error, retry } = useRoles();
  const navigate = useNavigate();

  useEffect(() => {
    if (loading || error) return;
    const ok = roles.some((r) => allow.includes(r));
    if (!ok) navigate({ to: rolePath(primary) });
  }, [loading, error, roles, primary, allow, navigate]);

  if (error) return <RolesLoadError onRetry={retry} />;

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border bg-card">
        {/* Ordem no DOM = ordem de leitura no desktop: título, abas, seletor de
            loja (o teclado segue a tela). No celular, uma grade põe título e
            seletor na 1ª linha e as abas numa 2ª, com rolagem lateral própria
            (antes ficava tudo numa linha só e, a 390 px, "Comissões", "Perfil"
            e o seletor saíam da tela cortados). Do md para cima: uma linha, com
            as abas rolando se não couberem (o /platform tem 20). */}
        <div className="container mx-auto grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-2 md:flex md:h-14 md:py-0">
          <div className="flex min-w-0 items-center gap-2 font-semibold whitespace-nowrap">
            <Shield className="h-4 w-4 shrink-0 text-primary" />
            <span className="truncate">{title}</span>
          </div>
          <nav
            aria-label={`Navegação de ${title}`}
            className="col-span-2 row-start-2 flex min-w-0 items-center gap-1 overflow-x-auto md:ml-auto"
          >
            {nav.map((n) => (
              <Link
                key={n.to}
                to={n.to}
                className="shrink-0 whitespace-nowrap px-3 py-1.5 text-sm rounded-md transition any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center"
                // cor só num dos dois estados: somadas, a cinza vencia na aba ativa
                // e o texto sumia no destaque (contraste 2,42 no tema claro)
                inactiveProps={{
                  className: "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                }}
                activeProps={{ className: "bg-accent text-accent-foreground font-medium" }}
              >
                {n.label}
              </Link>
            ))}
          </nav>
          <div className="col-start-2 row-start-1 shrink-0">
            <ContextSwitcher compact />
          </div>
        </div>
      </header>
      <main id={ID_DO_CONTEUDO} tabIndex={-1} className="container mx-auto px-4 py-6 outline-none">
        {aviso}
        <Outlet />
      </main>
    </div>
  );
}
