import { Progress } from "@/components/ui/progress";
import { resta, type SaldoDoClube } from "@/lib/financeiro/clube";

/** O que resta de cada serviço no período de agora. */
export function SaldoDoPeriodo({ saldo }: { saldo: SaldoDoClube[] }) {
  return (
    <ul className="space-y-2">
      {saldo.map((s) => (
        <li key={s.servico} className="space-y-1">
          <div className="flex justify-between gap-3 text-sm">
            <span className="min-w-0 break-words">{s.servico}</span>
            <span className="shrink-0 text-muted-foreground">
              {resta(s) === 1 ? "resta 1" : `restam ${resta(s)}`} de {s.quantidade}
            </span>
          </div>
          <Progress
            value={(Math.min(s.usados, s.quantidade) * 100) / s.quantidade}
            aria-label={`Usos de ${s.servico} neste período`}
          />
        </li>
      ))}
    </ul>
  );
}
