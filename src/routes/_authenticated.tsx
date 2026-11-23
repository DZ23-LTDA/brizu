import { createFileRoute, Outlet, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useUserContexts } from "@/hooks/use-contexts";
import { useRequireAuth } from "@/hooks/use-require-auth";
import { privatePageMeta } from "@/lib/seo";

export const Route = createFileRoute("/_authenticated")({
  head: () => privatePageMeta("Área restrita — DZ23 Barber"),
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  const { user, loading } = useRequireAuth();
  const { contexts, active, setActive, loading: ctxLoading } = useUserContexts();
  const navigate = useNavigate();

  // If the user lands on a bare root protected URL, route via Context Engine.
  useEffect(() => {
    if (loading || ctxLoading || !user) return;
    const path = window.location.pathname;
    if (path === "/" || path === "") {
      if (active) {
        navigate({ to: active.path as never, replace: true });
      } else if (contexts.length === 1) {
        setActive(contexts[0].key);
        navigate({ to: contexts[0].path as never, replace: true });
      } else if (contexts.length > 1) {
        navigate({ to: "/escolher-contexto", replace: true });
      }
    }
  }, [loading, ctxLoading, user, contexts, active, setActive, navigate]);

  if (loading || !user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return <Outlet />;
}
