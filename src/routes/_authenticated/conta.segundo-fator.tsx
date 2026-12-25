/**
 * Ativar o segundo fator da própria conta. Existe para quem vai receber o papel super_admin: ele só é
 * concedido a conta com o fator já verificado (R64-A), e a plataforma só abre para quem já tem o papel.
 */
import { createFileRoute, Link } from "@tanstack/react-router";
import { ShieldCheck } from "lucide-react";
import { MfaGate } from "@/components/auth/mfa-gate";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { privatePageMeta } from "@/lib/conteudo/seo";

export const Route = createFileRoute("/_authenticated/conta/segundo-fator")({
  // a sessão e os fatores só existem no navegador
  ssr: false,
  head: () => privatePageMeta("Segundo fator · Brizu"),
  component: SegundoFatorPage,
});

function SegundoFatorPage() {
  return (
    <MfaGate>
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <Card className="w-full max-w-md p-8 text-center">
          <ShieldCheck className="mx-auto h-10 w-10 text-gold-ink" aria-hidden="true" />
          <h1 className="mt-3 text-xl font-bold">Segundo fator ativo</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Sua conta já tem o código do autenticador. Avise quem pediu para você ativar.
          </p>
          <Button asChild className="mt-5 w-full">
            <Link to="/escolher-contexto">Continuar</Link>
          </Button>
        </Card>
      </div>
    </MfaGate>
  );
}
