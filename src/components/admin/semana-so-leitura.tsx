import { DIAS_DA_SEMANA, type DiaEditavel } from "@/lib/agenda/expediente/expediente-da-semana";
import { horasDoDia } from "@/lib/agenda/expediente/horario-do-profissional";

/** Os sete dias em texto, para quem só lê. */
export function SemanaSoLeitura({
  dias,
  fechado,
  rotulo,
}: {
  dias: readonly DiaEditavel[];
  /** o que dizer do dia sem expediente */
  fechado: string;
  rotulo: string;
}) {
  return (
    <ul className="max-w-md divide-y divide-border text-sm" aria-label={rotulo}>
      {DIAS_DA_SEMANA.map(({ weekday, nome }) => {
        const d = dias.find((x) => x.weekday === weekday);
        if (!d) return null;
        return (
          <li key={weekday} className="grid grid-cols-[5.5rem_1fr] gap-2 py-1.5">
            <span className="font-medium">{nome}</span>
            <span className={d.closed ? "text-muted-foreground" : "tabular-nums"}>
              {horasDoDia(d, fechado)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
