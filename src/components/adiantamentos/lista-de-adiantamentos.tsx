import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { formatCents, formatDateBR } from "@/lib/comum/format";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";
import {
  ROTULO_DA_BAIXA,
  situacaoDoAdiantamento,
  type BaixaDeAdiantamento,
  type Adiantamento,
} from "@/lib/financeiro/adiantamentos";

/** Os adiantamentos e o que já abateu deles, de uma pessoa, iguais na tela da dona e na do profissional. */
export function ListaDeAdiantamentos<V extends Adiantamento>({
  adiantamentos,
  baixas,
  fuso,
  acao,
}: {
  adiantamentos: readonly V[];
  baixas: readonly BaixaDeAdiantamento[];
  fuso: string;
  acao?: (adiantamento: V) => ReactNode;
}) {
  return (
    <>
      <ul className="divide-y">
        {adiantamentos.map((v) => (
          <li key={v.id} className="flex items-start justify-between gap-3 py-3 text-sm">
            <div className="min-w-0">
              <p>
                {formatDateBR(v.dado_em, fuso)}, {rotuloMetodoPagamento(v.forma)}
              </p>
              {v.cancelado_em ? (
                <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  Cancelado em {formatDateBR(v.cancelado_em, fuso)}: {v.cancelado_motivo}
                </p>
              ) : v.baixado_cents > 0 && v.baixado_cents < v.valor_cents ? (
                <p className="text-xs text-muted-foreground">
                  Já acertados {formatCents(v.baixado_cents)}
                </p>
              ) : null}
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              <span className="font-medium tabular-nums">{formatCents(v.valor_cents)}</span>
              <Badge variant="secondary">{situacaoDoAdiantamento(v)}</Badge>
              {acao?.(v)}
            </div>
          </li>
        ))}
      </ul>
      {baixas.length > 0 ? (
        <div className="border-t pt-3">
          <p className="text-xs font-medium text-muted-foreground">Acertos</p>
          <ul>
            {baixas.map((d) => (
              <li key={d.id} className="flex justify-between gap-3 py-1 text-sm">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {formatDateBR(d.em, fuso)}, {ROTULO_DA_BAIXA[d.tipo]}
                  {d.motivo ? `: ${d.motivo}` : ""}
                </span>
                <span className="shrink-0 tabular-nums">{formatCents(d.valor_cents)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}
