import { AlertTriangle } from "lucide-react";

import { Button } from "@/components/ui/button";

export function RolesLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-4">
      <div role="alert" className="max-w-md text-center">
        <AlertTriangle className="mx-auto h-8 w-8 text-destructive" aria-hidden="true" />
        <h1 className="mt-4 text-xl font-semibold">Não foi possível verificar seu acesso</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Sua sessão continua ativa. Tente carregar as permissões novamente.
        </p>
        <Button type="button" className="mt-6" onClick={onRetry}>
          Tentar novamente
        </Button>
      </div>
    </div>
  );
}
