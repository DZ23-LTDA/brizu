import { diaTemExpediente } from "@/lib/agenda/expediente/business-hours";

/**
 * A loja tem algum dia aberto? A mesma regra de private.brizu_no_expediente
 * (20261124002370 e 20261124003035): dia com closed = false, os dois horários preenchidos e abertura
 * diferente do fechamento (a regra única, horario-valido.ts). Loja nova
 * nasce com os 7 dias fechados até a dona salvar o expediente.
 */
export function temDiaAberto(
  dias: ReadonlyArray<{
    closed: boolean | null;
    opens_at: string | null;
    closes_at: string | null;
  }>,
): boolean {
  // abertura igual ao fechamento não é dia aberto (F20, migração 3035): a mesma regra do motor
  return dias.some((d) => d.closed === false && diaTemExpediente({ ...d, closed: false }));
}
