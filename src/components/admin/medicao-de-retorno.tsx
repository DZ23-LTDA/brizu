import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AMOSTRA_MINIMA,
  lerMedicao,
  parteDoAnterior,
  PASSOS_DO_AGENDAMENTO,
  type Medicao,
} from "@/lib/clientes/medicao-de-retorno";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

function Volta({ medicao }: { medicao: Medicao }) {
  const doRamo = useTextoDoRamo();
  const { clientes, voltaram } = medicao;
  return (
    <section aria-labelledby="medicao-volta" className="space-y-1">
      <h3 id="medicao-volta" className="titulo-item">
        Volta em 60 dias
      </h3>
      {clientes === 0 ? (
        <p className="text-sm text-muted-foreground">
          Ainda sem dados: a conta precisa de atendimentos concluídos há mais de 60 dias.
        </p>
      ) : (
        <>
          <p className="text-xl font-bold">{Math.round((voltaram / clientes) * 100)}%</p>
          <p className="text-sm">
            {voltaram} de {clientes}{" "}
            {clientes === 1 ? doRamo("cliente voltou") : doRamo("clientes voltaram")}.
          </p>
          {clientes < AMOSTRA_MINIMA && (
            <p className="text-xs text-muted-foreground">
              {doRamo("Poucos clientes: a porcentagem ainda muda muito.")}
            </p>
          )}
        </>
      )}
      <p className="text-xs text-muted-foreground">
        Entre quem veio de 5 a 2 meses atrás, quantos vieram de novo em até 60 dias.
      </p>
    </section>
  );
}

function Passos({ medicao, dias }: { medicao: Medicao; dias: number }) {
  const { passos } = medicao;
  return (
    <section aria-labelledby="medicao-passos" className="space-y-2">
      <h3 id="medicao-passos" className="titulo-item">
        Agendamento pela página, passo a passo ({dias} dias)
      </h3>
      {!passos.booking_started ? (
        <p className="text-sm text-muted-foreground">Ainda sem passos contados neste período.</p>
      ) : (
        <ol className="space-y-1">
          {PASSOS_DO_AGENDAMENTO.map(([passo, rotulo], i) => {
            const total = passos[passo] ?? 0;
            const anterior = i > 0 ? passos[PASSOS_DO_AGENDAMENTO[i - 1]![0]] : undefined;
            const parte = parteDoAnterior(total, anterior);
            return (
              <li key={passo} className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0">{rotulo}</span>
                <span className="shrink-0 tabular-nums">
                  <b>{total}</b>
                  {parte !== null && (
                    <span className="text-muted-foreground"> ({parte}% do anterior)</span>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      <p className="text-xs text-muted-foreground">
        Contagem de passagens, sem identificar ninguém: a mesma pessoa pode contar mais de uma vez.
      </p>
    </section>
  );
}

/** Só montar para quem gerencia a loja. */
export function MedicaoDeRetorno({ shopId, dias }: { shopId: string; dias: number }) {
  const medicao = useQuery({
    queryKey: ["medicao-de-retorno", shopId, dias],
    queryFn: () => lerMedicao(shopId, dias),
  });
  return (
    <Card className="border-gold/5">
      <CardHeader className="pb-2 border-b border-border/50 bg-muted/20">
        <CardTitle className="titulo-cartao">Retorno</CardTitle>
      </CardHeader>
      <CardContent className="pt-6">
        {medicao.isPending ? (
          <div className="flex justify-center p-6" role="status" aria-label="Carregando a medição">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden="true" />
          </div>
        ) : medicao.isError ? (
          <div role="alert" className="text-center text-sm text-muted-foreground">
            <p>Não foi possível carregar a medição.</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => void medicao.refetch()}
            >
              Tentar de novo
            </Button>
          </div>
        ) : (
          <div className="grid gap-6 md:grid-cols-2">
            <Volta medicao={medicao.data} />
            <Passos medicao={medicao.data} dias={dias} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
