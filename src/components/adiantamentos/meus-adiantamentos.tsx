import { useQuery } from "@tanstack/react-query";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Card } from "@/components/ui/card";
import { ListaDeAdiantamentos } from "@/components/adiantamentos/lista-de-adiantamentos";
import { formatCents } from "@/lib/comum/format";
import { lerMeusAdiantamentos } from "@/lib/financeiro/adiantamentos";

/** Os adiantamentos do próprio profissional: quanto ainda será descontado, o que recebeu e o que já foi acertado. */
export function MeusAdiantamentos({ loja, fuso }: { loja: string; fuso: string }) {
  const leitura = useQuery({
    queryKey: ["meus-adiantamentos", loja],
    queryFn: () => lerMeusAdiantamentos(loja),
    // são de quem está usando a tela: nada fica guardado para a próxima pessoa
    gcTime: 0,
  });
  if (leitura.isError) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível carregar os seus adiantamentos."
        onTentar={() => void leitura.refetch()}
        tentando={leitura.isFetching}
      />
    );
  }
  if (!leitura.data) return null;
  const { saldo_cents, adiantamentos, baixas } = leitura.data;
  return (
    <Card className="overflow-hidden p-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-5 py-3">
        <h2 className="text-sm font-medium">Meus adiantamentos</h2>
        <p className="text-sm">
          <span className="text-muted-foreground">Falta descontar</span>{" "}
          <span className="font-semibold tabular-nums">{formatCents(saldo_cents)}</span>
        </p>
      </div>
      {adiantamentos.length === 0 ? (
        <p className="p-6 text-sm text-muted-foreground">Nenhum adiantamento registrado.</p>
      ) : (
        <div className="px-5 pb-3">
          <ListaDeAdiantamentos adiantamentos={adiantamentos} baixas={baixas} fuso={fuso} />
        </div>
      )}
    </Card>
  );
}
