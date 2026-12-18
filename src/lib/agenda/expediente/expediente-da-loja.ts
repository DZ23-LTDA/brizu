/**
 * A loja tem algum dia aberto? A mesma regra de private.brizu_no_expediente
 * (20261124002370): dia com closed = false e os dois horários preenchidos. Loja nova
 * nasce com os 7 dias fechados até a dona salvar o expediente.
 */
export function temDiaAberto(
  dias: ReadonlyArray<{
    closed: boolean | null;
    opens_at: string | null;
    closes_at: string | null;
  }>,
): boolean {
  return dias.some((d) => d.closed === false && d.opens_at !== null && d.closes_at !== null);
}
