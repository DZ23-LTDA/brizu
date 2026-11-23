// Fonte única para "intervalo visível da grade" (Agenda Dia/Semana, etc).
// Lê linhas da tabela business_hours (weekday 0=Dom..6=Sáb) e devolve
// startHour/endHour já normalizados — mesma regra do tISO() em
// availability.server.ts: closes_at "00:00" = 24h (fechamento à meia-noite).

export type BusinessHourRow = {
  weekday: number;
  opens_at: string | null;
  closes_at: string | null;
  closed: boolean;
};

const DEFAULT_HOURS = { startHour: 9, endHour: 19 } as const;

function weekdayFromISO(dateISO: string): number {
  // Fixa meio-dia em America/Sao_Paulo pra evitar drift de fuso ao extrair o weekday.
  return new Date(`${dateISO}T12:00:00-03:00`).getDay();
}

function normalize(opens: string, closes: string): { startHour: number; endHour: number } {
  const [oh, om] = opens.split(":").map(Number);
  const [ch, cm] = closes.split(":").map(Number);
  const startHour = Math.floor((oh || 0) + (om || 0) / 60);
  let endHour: number;
  if ((ch || 0) === 0 && (cm || 0) === 0) endHour = 24;
  else endHour = (ch || 0) + ((cm || 0) > 0 ? 1 : 0);
  if (endHour <= startHour) endHour = Math.min(24, startHour + 1);
  return { startHour, endHour };
}

export function computeDayHours(
  rows: BusinessHourRow[],
  dateISO: string,
): { startHour: number; endHour: number } {
  const wd = weekdayFromISO(dateISO);
  const bh = rows.find((r) => r.weekday === wd);
  if (!bh || bh.closed || !bh.opens_at || !bh.closes_at) return { ...DEFAULT_HOURS };
  return normalize(bh.opens_at, bh.closes_at);
}

// Para a aba "Semana" precisamos de UMA grade que comporte todos os 7 dias.
// Calculamos a união: menor abertura entre os dias abertos, maior fechamento.
// Se a semana inteira estiver fechada, cai no default.
export function computeWeekHours(
  rows: BusinessHourRow[],
  weekStart: Date,
): { startHour: number; endHour: number } {
  let minStart = 24;
  let maxEnd = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date(weekStart);
    d.setDate(d.getDate() + i);
    const wd = d.getDay();
    const bh = rows.find((r) => r.weekday === wd);
    if (!bh || bh.closed || !bh.opens_at || !bh.closes_at) continue;
    const { startHour, endHour } = normalize(bh.opens_at, bh.closes_at);
    if (startHour < minStart) minStart = startHour;
    if (endHour > maxEnd) maxEnd = endHour;
  }
  if (maxEnd <= minStart) return { ...DEFAULT_HOURS };
  return { startHour: minStart, endHour: maxEnd };
}
