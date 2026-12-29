import { AvisoDeErro } from "@/components/aviso-de-erro";
import { formatCents } from "@/lib/comum/format";
import type { ComissoesPagas } from "@/lib/financeiro/pagar-comissoes";

/** "2026-12-01" vira "dezembro de 2026". */
const nomeDoMes = (mes: string) =>
  new Date(`${mes}T12:00:00Z`).toLocaleDateString("pt-BR", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

/** Quanto foi pago neste mês e no anterior, pelo dia do pagamento, e quanto disso não está nas despesas. */
export function PagoNoMes({
  pagas,
  onTentar,
}: {
  pagas: ComissoesPagas | null;
  onTentar: () => void;
}) {
  if (!pagas) {
    return (
      <AvisoDeErro mensagem="Não foi possível carregar o total pago no mês." onTentar={onTentar} />
    );
  }
  return (
    <dl className="flex flex-wrap gap-x-8 gap-y-3 text-sm">
      {pagas.meses.map((m) => (
        <div key={m.mes}>
          <dt className="text-muted-foreground">Pago em {nomeDoMes(m.mes)}</dt>
          <dd className="font-semibold tabular-nums">{formatCents(m.pago_cents)}</dd>
          {m.devolvida_cents > 0 ? (
            <dd className="text-xs text-muted-foreground">
              Já sem {formatCents(m.devolvida_cents)} de serviço devolvido
            </dd>
          ) : null}
          {m.sem_despesa_cents > 0 ? (
            <dd className="max-w-xs text-xs text-muted-foreground">
              {formatCents(m.sem_despesa_cents)} foram pagos antes de a comissão entrar sozinha nas
              despesas. Se quiser, lance esse valor em Entradas e saídas.
            </dd>
          ) : null}
        </div>
      ))}
    </dl>
  );
}
