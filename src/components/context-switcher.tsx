import { useNavigate } from "@tanstack/react-router";
import { Check, ChevronDown, Building2, Scissors, User, Shield } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useUserContexts } from "@/hooks/use-contexts";
import type { UserContext } from "@/lib/loja/active-context";

function kindIcon(kind: UserContext["kind"]) {
  switch (kind) {
    case "platform":
      return <Shield className="h-3.5 w-3.5" />;
    case "admin":
      return <Building2 className="h-3.5 w-3.5" />;
    case "professional":
      return <Scissors className="h-3.5 w-3.5" />;
    case "customer":
      return <User className="h-3.5 w-3.5" />;
  }
}

export function ContextSwitcher({ compact = false }: { compact?: boolean }) {
  const { contexts, active, setActive, loading } = useUserContexts();
  const navigate = useNavigate();

  if (loading || contexts.length <= 1) return null;

  const current = active ?? contexts[0];

  function pick(ctx: UserContext) {
    setActive(ctx.key);
    navigate({ to: ctx.path });
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          data-ctx
          className={compact ? "gap-2 min-w-0 max-w-32 md:max-w-[260px]" : "gap-2 max-w-[260px]"}
        >
          {kindIcon(current.kind)}
          <span className="truncate text-xs">
            {compact ? (current.shopName ?? current.label) : current.label}
          </span>
          <ChevronDown className="h-3.5 w-3.5 opacity-60 shrink-0" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel className="text-xs">Trocar contexto</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {contexts.map((ctx) => {
          const isActive = ctx.key === current.key;
          return (
            <DropdownMenuItem
              key={ctx.key}
              onSelect={() => pick(ctx)}
              className="flex items-center gap-2"
            >
              <span className="text-muted-foreground">{kindIcon(ctx.kind)}</span>
              <span className="flex-1 truncate text-sm">{ctx.label}</span>
              {isActive && <Check className="h-3.5 w-3.5 text-primary" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
