import { TrendingUp } from "lucide-react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { FaturamentoDoDia } from "@/lib/financeiro/faturamento-diario";
import { formatMoney } from "@/lib/comum/format";
import { rotuloDia } from "@/lib/shop-clock";
import { cn } from "@/lib/utils";

/**
 * Faturamento do período no Início (F14b, B3 §8a): barras por dia, só com
 * atendimentos finalizados. Leve, sem biblioteca de gráfico; o resumo em
 * texto (total, média e melhor dia) é o que o leitor de tela lê, e as barras
 * ficam escondidas dele.
 */
export function FaturamentoDoPeriodo({
  dias,
  periodo,
  carregando,
  erro,
  onTentar,
}: {
  dias: readonly FaturamentoDoDia[] | null;
  periodo: number;
  carregando: boolean;
  erro: string | null;
  onTentar: () => void;
}) {
  return (
    <Card
      className="border-gold/5 overflow-hidden lg:col-span-3"
      data-conferido="inicio-faturamento"
    >
      <CardHeader className="pb-2 border-b border-border/50 bg-muted/20">
        <CardTitle className="text-sm font-bold text-muted-foreground flex items-center gap-2">
          <TrendingUp className="h-4 w-4 text-gold-ink" aria-hidden="true" /> Faturamento do período
        </CardTitle>
      </CardHeader>
      <CardContent className="pt-6">
        {erro ? (
          <AvisoDeErro mensagem="Não foi possível carregar o faturamento." onTentar={onTentar} />
        ) : carregando || !dias ? (
          <div
            className="space-y-3"
            role="status"
            aria-busy="true"
            aria-label="Carregando faturamento"
          >
            <Skeleton className="h-6 w-1/3" />
            <Skeleton className="h-28 w-full" />
          </div>
        ) : (
          <Grafico dias={dias} periodo={periodo} />
        )}
      </CardContent>
    </Card>
  );
}

function Grafico({ dias, periodo }: { dias: readonly FaturamentoDoDia[]; periodo: number }) {
  const total = dias.reduce((s, d) => s + d.amount, 0);
  const maior = dias.reduce(
    (m, d) => (d.amount > m.amount ? d : m),
    dias[0] ?? { date: "", amount: 0 },
  );
  const teto = Math.max(maior.amount, 1);
  const media = dias.length ? total / dias.length : 0;

  if (total === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Nenhum faturamento nos últimos {periodo} dias.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        <div>
          <dt className="text-xs font-bold text-muted-foreground">Total</dt>
          <dd className="text-xl font-bold tabular-nums">{formatMoney(total)}</dd>
        </div>
        <div>
          <dt className="text-xs font-bold text-muted-foreground">Média por dia</dt>
          <dd className="text-xl font-bold tabular-nums">{formatMoney(media)}</dd>
        </div>
        <div className="col-span-2 sm:col-span-1">
          <dt className="text-xs font-bold text-muted-foreground">Melhor dia</dt>
          <dd className="text-xl font-bold tabular-nums">
            {rotuloDia(maior.date, { day: "2-digit", month: "short" })} ·{" "}
            {formatMoney(maior.amount)}
          </dd>
        </div>
      </dl>
      {/* as barras repetem o resumo acima: fora do leitor de tela */}
      <div
        className="flex h-28 items-end gap-px"
        aria-hidden="true"
        data-testid="faturamento-barras"
      >
        {dias.map((d) => (
          <div
            key={d.date}
            title={`${rotuloDia(d.date, { day: "2-digit", month: "short" })}: ${formatMoney(d.amount)}`}
            className={cn("min-w-0 flex-1 rounded-t-sm", d.amount > 0 ? "bg-gold" : "bg-muted")}
            style={{ height: `${Math.max(d.amount > 0 ? 4 : 1, (d.amount / teto) * 100)}%` }}
          />
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Últimos {periodo} dias, só atendimentos finalizados, no dia da loja.
      </p>
    </div>
  );
}
