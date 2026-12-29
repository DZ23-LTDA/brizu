import { useQuery } from "@tanstack/react-query";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { formatCents, formatDateBR } from "@/lib/comum/format";
import { lerMinhasGorjetas } from "@/lib/financeiro/gorjetas";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/** As gorjetas do próprio profissional que passaram pelo caixa: quanto falta receber e as últimas. */
export function MinhasGorjetas({ loja, fuso }: { loja: string; fuso: string }) {
  const doRamo = useTextoDoRamo();
  const leitura = useQuery({
    queryKey: ["minhas-gorjetas", loja],
    queryFn: () => lerMinhasGorjetas(loja),
    // são de quem está usando a tela: nada fica guardado para a próxima pessoa
    gcTime: 0,
  });
  if (leitura.isError) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível carregar as suas gorjetas."
        onTentar={() => void leitura.refetch()}
        tentando={leitura.isFetching}
      />
    );
  }
  if (!leitura.data) return null;
  const { a_receber_cents, gorjetas } = leitura.data;
  return (
    <Card className="overflow-hidden p-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-5 py-3">
        <h2 className="text-sm font-medium">Gorjetas</h2>
        <p className="text-sm">
          <span className="text-muted-foreground">A receber</span>{" "}
          <span className="font-semibold tabular-nums">{formatCents(a_receber_cents)}</span>
        </p>
      </div>
      {gorjetas.length === 0 ? (
        <p className="p-6 text-sm text-muted-foreground">
          Nenhuma gorjeta passou pelo caixa. A que você recebeu em mãos não aparece aqui.
        </p>
      ) : (
        <ul className="divide-y">
          {gorjetas.map((g) => (
            <li key={g.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
              <span>{formatDateBR(g.registrada_em, fuso)}</span>
              <span className="flex items-center gap-3">
                <span className="font-medium tabular-nums">{formatCents(g.valor_cents)}</span>
                <Badge variant={g.entregue_em && !g.devolvida ? "default" : "secondary"}>
                  {g.devolvida
                    ? doRamo("Devolvida ao cliente")
                    : g.entregue_em
                      ? "Entregue"
                      : "Falta receber"}
                </Badge>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
