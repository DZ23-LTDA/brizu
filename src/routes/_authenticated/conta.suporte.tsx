/** Os acessos do suporte do Brizu à conta da pessoa (e ao estabelecimento de que ela é dona). */
import { createFileRoute, Link } from "@tanstack/react-router";
import { AcessosDoSuporte } from "@/components/conta/acessos-do-suporte";
import { FichasAbertasPeloSuporte } from "@/components/conta/fichas-abertas-pelo-suporte";
import { Button } from "@/components/ui/button";
import { privatePageMeta } from "@/lib/conteudo/seo";

export const Route = createFileRoute("/_authenticated/conta/suporte")({
  head: () => privatePageMeta("Acessos do suporte · Brizu"),
  component: ContaSuportePage,
});

function ContaSuportePage() {
  return (
    <main className="mx-auto max-w-xl space-y-5 p-6">
      <div>
        <h1 className="text-2xl font-bold">Acessos do suporte</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Quando você pede ajuda, a equipe do Brizu pode entrar na sua conta por até 30 minutos. Ela
          não vê fichas de saúde, conversas nem fotos dos clientes, não mexe em dinheiro e não troca
          sua senha. Cada entrada aparece aqui.
        </p>
      </div>
      <AcessosDoSuporte />
      <FichasAbertasPeloSuporte />
      <Button asChild variant="outline">
        <Link to="/escolher-contexto">Voltar</Link>
      </Button>
    </main>
  );
}
