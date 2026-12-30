import { createFileRoute } from "@tanstack/react-router";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { NotasDoMesDaLoja } from "@/components/fiscal/notas-do-mes";
import { Skeleton } from "@/components/ui/skeleton";
import { useActiveShop } from "@/hooks/use-active-shop";
import { relogioDaLoja } from "@/lib/shop-clock";

export const Route = createFileRoute("/_authenticated/admin/nota-fiscal/notas")({
  component: NotasDoMesPage,
});

/** As comandas fechadas do mês e a nota de cada uma. Dona, sócia e administração: a trava é a de Nota fiscal. */
function NotasDoMesPage() {
  const { shop, loading, error } = useActiveShop({ kind: "admin" });
  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Notas do mês</h1>
        <p className="mt-1 text-muted-foreground">
          As comandas fechadas no mês e em que pé está a nota de cada uma.
        </p>
      </div>
      {loading ? (
        <Skeleton role="status" aria-label="Carregando as notas do mês" className="h-64 w-full" />
      ) : shop ? (
        <NotasDoMesDaLoja key={shop.id} shopId={shop.id} fuso={relogioDaLoja(shop)} />
      ) : (
        <AvisoDeErro
          mensagem={
            error
              ? "Não foi possível carregar o seu estabelecimento."
              : "Escolha um estabelecimento para continuar."
          }
          onTentar={() => window.location.reload()}
        />
      )}
    </div>
  );
}
