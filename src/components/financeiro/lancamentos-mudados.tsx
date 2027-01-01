import { useInfiniteQuery } from "@tanstack/react-query";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { dataPuraBR, formatMoney } from "@/lib/comum/format";
import {
  lerLancamentosMudados,
  MUDADOS_POR_PAGINA,
  type LancamentoMudado,
} from "@/lib/financeiro/lancamentos";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";

function lado(l: LancamentoMudado["antes"]): string {
  return [
    formatMoney(l.centavos / 100),
    l.dia && dataPuraBR(l.dia),
    rotuloMetodoPagamento(l.forma),
    l.categoria ?? "Sem categoria",
    l.descricao,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** O que a dona e a sócia corrigiram ou cancelaram, com o motivo. Nada aqui entra em total. */
export function LancamentosMudados({ loja }: { loja: { id: string; timezone: string } }) {
  const leitura = useInfiniteQuery({
    queryKey: ["fin-mudados", loja.id],
    initialPageParam: null as LancamentoMudado | null,
    queryFn: ({ pageParam }) => lerLancamentosMudados(loja.id, pageParam),
    getNextPageParam: (pagina) =>
      pagina.length === MUDADOS_POR_PAGINA ? pagina[pagina.length - 1] : undefined,
  });
  const mudados = leitura.data?.pages.flat() ?? [];
  const quando = (iso: string) =>
    new Date(iso).toLocaleString("pt-BR", {
      timeZone: loja.timezone,
      dateStyle: "short",
      timeStyle: "short",
    });

  return (
    <Card className="overflow-hidden p-0">
      {leitura.isLoading && (
        <p className="p-6 text-center text-sm text-muted-foreground">Carregando…</p>
      )}
      <ul className="divide-y divide-border">
        {mudados.map((m) => (
          <li key={m.id} className="space-y-1 p-3 text-sm">
            <p className="font-medium">
              {m.tipo === "income" ? "Receita" : "Despesa"}{" "}
              {m.cancelado ? "cancelada" : "corrigida"}
            </p>
            <p>
              Antes: {lado(m.antes)}
              {m.depois && (
                <>
                  <br />
                  Depois: {lado(m.depois)}
                </>
              )}
            </p>
            <p className="text-muted-foreground">
              Motivo: {m.explicacao}. {m.quem ?? "Pessoa sem nome"}, {quando(m.quando)}
            </p>
          </li>
        ))}
      </ul>
      {leitura.isSuccess && mudados.length === 0 && (
        <p className="p-6 text-center text-sm text-muted-foreground">
          Nenhum lançamento corrigido ou cancelado.
        </p>
      )}
      {leitura.isError && (
        <AvisoDeErro
          className="m-3"
          mensagem="Não foi possível carregar os corrigidos e cancelados."
          onTentar={() =>
            void (leitura.isFetchNextPageError ? leitura.fetchNextPage() : leitura.refetch())
          }
          tentando={leitura.isFetching}
        />
      )}
      {leitura.hasNextPage && !leitura.isError && (
        <div className="border-t border-border p-3">
          <Button
            size="sm"
            variant="outline"
            className="min-h-11"
            disabled={leitura.isFetching}
            onClick={() => void leitura.fetchNextPage()}
          >
            {leitura.isFetchingNextPage ? "Carregando…" : "Ver mais"}
          </Button>
        </div>
      )}
    </Card>
  );
}
