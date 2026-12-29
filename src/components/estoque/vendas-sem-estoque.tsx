import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatQuando } from "@/lib/comum/datetime";
import {
  chaveDasVendasSemEstoque,
  conferirVendaSemEstoque,
  quantidade,
  vendasSemEstoque,
} from "@/lib/loja/venda-de-produto";

/** O que saiu na comanda além do estoque. A gestão acerta a contagem no produto e tira da lista. */
export function VendasSemEstoque({ shopId, fuso }: { shopId: string; fuso: string }) {
  const qc = useQueryClient();
  const leitura = useQuery({
    queryKey: chaveDasVendasSemEstoque(shopId),
    queryFn: () => vendasSemEstoque(shopId),
  });
  const conferir = useMutation({
    mutationFn: conferirVendaSemEstoque,
    onSuccess: () => qc.invalidateQueries({ queryKey: chaveDasVendasSemEstoque(shopId) }),
    onError: () => toast.error("Não foi possível tirar da lista. Tente de novo."),
  });

  if (leitura.isError) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível ver as vendas acima do estoque."
        onTentar={() => void leitura.refetch()}
        tentando={leitura.isFetching}
      />
    );
  }
  if (!leitura.data?.total) return null;
  const { total, vendas } = leitura.data;

  return (
    <section aria-labelledby="vendas-sem-estoque">
      <Card className="border-status-aviso/30">
        <div className="space-y-1 p-4">
          <h2 id="vendas-sem-estoque" className="font-semibold">
            Vendido além do estoque
          </h2>
          <p className="text-sm text-muted-foreground">
            O estoque parou em zero nestas vendas. Conte o produto, ajuste a quantidade e marque
            como conferido.
          </p>
        </div>
        <ul className="divide-y divide-border border-t border-border">
          {vendas.map((v) => (
            <li key={v.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="min-w-0">
                <p className="font-medium [overflow-wrap:anywhere]">{v.produto}</p>
                <p className="text-sm text-muted-foreground">
                  {formatQuando(v.em, fuso)}, comanda #{v.comanda_id.slice(0, 8)}. Vendido:{" "}
                  {quantidade(v.vendido, v.unidade)}. No estoque havia{" "}
                  {quantidade(v.baixado, v.unidade)}.
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={conferir.isPending}
                aria-label={`Marcar como conferida a venda de ${v.produto}`}
                onClick={() => conferir.mutate(v.id)}
              >
                Já conferi
              </Button>
            </li>
          ))}
        </ul>
        {total > vendas.length ? (
          <p className="border-t border-border p-4 text-sm text-muted-foreground">
            Mais {total - vendas.length}, que aparecem conforme estas saem da lista.
          </p>
        ) : null}
      </Card>
    </section>
  );
}
