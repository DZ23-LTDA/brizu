import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { Loader2, Building2, Scissors, User, Shield, ChevronRight } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useUserContexts } from "@/hooks/use-contexts";
import type { UserContext } from "@/lib/active-context";
import { Card } from "@/components/ui/card";
import { privatePageMeta } from "@/lib/seo";

export const Route = createFileRoute("/escolher-contexto")({
  head: () => privatePageMeta("Escolher contexto — DZ23 Barber"),
  component: ChooseContextPage,
});

function kindIcon(kind: UserContext["kind"]) {
  switch (kind) {
    case "platform":
      return <Shield className="h-5 w-5 text-primary" />;
    case "admin":
      return <Building2 className="h-5 w-5 text-primary" />;
    case "professional":
      return <Scissors className="h-5 w-5 text-primary" />;
    case "customer":
      return <User className="h-5 w-5 text-primary" />;
  }
}

function ChooseContextPage() {
  const navigate = useNavigate();
  const { user, loading: authLoading } = useAuth();
  const { contexts, setActive, loading } = useUserContexts();

  useEffect(() => {
    if (!authLoading && !user) navigate({ to: "/login" });
  }, [authLoading, user, navigate]);

  // Funnel recovery: if the visitor picked a plan before logging in, resume
  // checkout instead of showing the context picker.
  useEffect(() => {
    if (typeof window === "undefined" || authLoading || !user) return;
    const plan = window.sessionStorage.getItem("selected_plan");
    const cycle = window.sessionStorage.getItem("selected_cycle") ?? "monthly";
    if (plan) {
      window.location.href = `/checkout?plan=${encodeURIComponent(plan)}&cycle=${encodeURIComponent(cycle)}`;
    }
  }, [authLoading, user]);

  // Single context → skip the chooser entirely.
  useEffect(() => {
    if (loading) return;
    if (contexts.length === 1) {
      const only = contexts[0];
      setActive(only.key);
      navigate({ to: only.path as never, replace: true });
    }
  }, [loading, contexts, setActive, navigate]);

  function pick(ctx: UserContext) {
    setActive(ctx.key);
    navigate({ to: ctx.path as never });
  }

  if (loading || authLoading || !user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-lg">
        <div className="mb-6 text-center">
          <h1 className="text-2xl font-semibold">Como você quer entrar?</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Sua conta tem múltiplos contextos. Escolha um para continuar.
          </p>
        </div>
        <div className="space-y-2">
          {contexts.map((ctx) => (
            <Card
              key={ctx.key}
              className="p-4 flex items-center gap-3 hover:bg-accent cursor-pointer transition"
              onClick={() => pick(ctx)}
              role="button"
            >
              <div className="w-10 h-10 rounded-md bg-primary/10 flex items-center justify-center shrink-0">
                {kindIcon(ctx.kind)}
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-medium truncate">{ctx.shopName ?? ctx.label}</p>
                <p className="text-xs text-muted-foreground truncate">{ctx.label}</p>
              </div>
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}
