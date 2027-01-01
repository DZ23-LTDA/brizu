import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import type { usePaginasDeComissoes } from "@/components/comissoes/use-paginas-de-comissoes";

/** O pé da lista de comissões: carregando, falha com nova tentativa, ou "Ver mais". */
export function FimDaLista({
  lista: { itens, proximo, fase, continuar },
}: {
  lista: ReturnType<typeof usePaginasDeComissoes>;
}) {
  if (fase === "falha") {
    return (
      <AvisoDeErro
        mensagem="Não foi possível carregar a lista de comissões."
        onTentar={() => void continuar()}
      />
    );
  }
  if (fase === "carregando" && itens.length === 0) {
    return <p className="py-2 text-sm text-muted-foreground">Carregando…</p>;
  }
  if (!proximo) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      className="min-h-11 w-full sm:w-auto"
      aria-disabled={fase === "carregando"}
      onClick={() => void continuar()}
    >
      {fase === "carregando" ? "Carregando…" : "Ver mais"}
    </Button>
  );
}
