import { ID_DO_CONTEUDO, PularParaConteudo } from "@/components/pular-para-conteudo";
import { createFileRoute, Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Calendar, Clock, Gift, History, LogOut, Package, Scissors, User } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { ContextSwitcher } from "@/components/context-switcher";

import { type AppRoleStr } from "@/lib/rbac.functions";
import { guardaDePapel } from "@/lib/route-role-guard";
import { setActiveContextKey } from "@/lib/active-context";
import { logoutWithLocalCleanup } from "@/lib/logout";

const APP_ALLOW: AppRoleStr[] = [
  "customer",
  "user",
  "super_admin",
  "owner",
  "admin",
  "manager",
  "reception",
  "professional",
];

export const Route = createFileRoute("/_authenticated/app")({
  ssr: false,
  beforeLoad: () => guardaDePapel({ permitidos: APP_ALLOW, semPermissao: "/login" }),
  component: ClientAppLayout,
});

const NAV = [
  { to: "/app", label: "Início", icon: Clock, exact: true },
  { to: "/app/agendar", label: "Agendar", icon: Calendar },
  { to: "/app/historico", label: "Histórico", icon: History },
  { to: "/app/pacotes", label: "Pacotes", icon: Package },
  { to: "/app/fidelidade", label: "Fidelidade", icon: Gift },
  { to: "/app/perfil", label: "Perfil", icon: User },
];

function ClientAppLayout() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [loggingOut, setLoggingOut] = useState(false);
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  async function logout() {
    if (loggingOut) return;
    setLoggingOut(true);
    const result = await logoutWithLocalCleanup({
      signOut: () => supabase.auth.signOut({ scope: "local" }),
      clearLocalState: () => {
        setActiveContextKey(null);
        queryClient.clear();
      },
    });
    if (result.ok) toast.success("Você saiu da sua conta.");
    else {
      toast.warning(
        "Os dados locais foram limpos, mas não foi possível confirmar a saída no servidor.",
      );
    }
    await navigate({ to: "/login", replace: true });
  }

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <PularParaConteudo />
      <header className="border-b border-border bg-background">
        <div className="mx-auto max-w-3xl px-4 py-4 flex items-center justify-between">
          <Link
            to="/app"
            className="flex items-center gap-2 font-semibold any-pointer-coarse:min-h-11"
          >
            <Scissors className="h-5 w-5 text-primary" />
            Minha conta
          </Link>
          <div className="flex items-center gap-2">
            <ContextSwitcher compact />
            <Button variant="ghost" size="sm" onClick={logout} disabled={loggingOut}>
              <LogOut className="h-4 w-4 mr-1" /> Sair
            </Button>
          </div>
        </div>
      </header>
      <main
        id={ID_DO_CONTEUDO}
        tabIndex={-1}
        className="flex-1 mx-auto w-full max-w-3xl px-4 py-6 pb-44 outline-none"
      >
        <Outlet />
      </main>
      <nav
        aria-label="Minha conta"
        className="fixed bottom-0 inset-x-0 border-t border-border bg-background"
      >
        <div className="mx-auto max-w-3xl grid grid-cols-6 text-xs">
          {NAV.map((item) => {
            const active = item.exact ? pathname === item.to : pathname.startsWith(item.to);
            const Icon = item.icon;
            return (
              <Link
                key={item.to}
                to={item.to}
                // sem isto o "Início" (/app) também se anunciava como página atual nas outras
                activeOptions={{ exact: item.exact }}
                className={[
                  "flex flex-col items-center gap-1 py-2",
                  active ? "font-semibold text-primary" : "text-muted-foreground",
                ].join(" ")}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
