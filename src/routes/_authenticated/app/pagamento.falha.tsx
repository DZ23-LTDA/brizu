import { createFileRoute, Link } from "@tanstack/react-router";
import { XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

/**
 * `cancel_url` do checkout Stripe/Woovi. "Tentar novamente" precisa levar de
 * volta ao fluxo que cria a cobrança — /checkout, que reidrata plano e ciclo do
 * sessionStorage. Antes o botão ia para /app/historico e não tentava nada.
 */
export const Route = createFileRoute("/_authenticated/app/pagamento/falha")({
  component: () => (
    <div className="container max-w-md py-12">
      <Card>
        <CardContent className="pt-8 text-center space-y-4">
          <XCircle className="h-16 w-16 text-destructive mx-auto" />
          <h1 className="text-2xl font-bold">Pagamento não concluído</h1>
          <p className="text-muted-foreground">
            Nada foi cobrado nesta tentativa. Você pode tentar de novo quando quiser.
          </p>
          <Button asChild className="w-full">
            <Link to="/checkout">Tentar novamente</Link>
          </Button>
          <Button asChild variant="ghost" className="w-full">
            <Link to="/admin/assinaturas">Ver minha assinatura</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  ),
});
