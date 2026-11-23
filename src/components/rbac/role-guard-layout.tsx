import { createFileRoute, Outlet, Link, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { Loader2, Shield } from "lucide-react";
import { useRoles, rolePath, type AppRole } from "@/hooks/use-role";
import { ContextSwitcher } from "@/components/context-switcher";
import { RolesLoadError } from "@/components/rbac/roles-load-error";

type GuardProps = { allow: AppRole[]; title: string; nav: { to: string; label: string }[] };

export function RoleGuardLayout({ allow, title, nav }: GuardProps) {
  const { primary, roles, loading, error, retry } = useRoles();
  const navigate = useNavigate();

  useEffect(() => {
    if (loading || error) return;
    const ok = roles.some((r) => allow.includes(r));
    if (!ok) navigate({ to: rolePath(primary) as never });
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
        <div className="container mx-auto flex items-center justify-between px-4 h-14">
          <div className="flex items-center gap-2 font-semibold">
            <Shield className="h-4 w-4 text-primary" />
            {title}
          </div>
          <nav className="flex items-center gap-1">
            {nav.map((n) => (
              <Link
                key={n.to}
                to={n.to as never}
                className="px-3 py-1.5 text-sm rounded-md text-muted-foreground hover:bg-accent hover:text-foreground transition"
                activeProps={{
                  className: "px-3 py-1.5 text-sm rounded-md bg-accent text-foreground font-medium",
                }}
              >
                {n.label}
              </Link>
            ))}
            <ContextSwitcher compact />
          </nav>
        </div>
      </header>
      <main className="container mx-auto px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
}
