import { dataValida, diaDaSemana } from "@/lib/shop-clock";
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

/**
 * Regra única de "dia com expediente": existe a linha, não está marcada como
 * fechada e tem abertura e fechamento. Usada pela grade da Agenda, pelo motor
 * de horários (availability.server.ts) e pelos dias fechados do calendário.
 */
export function diaTemExpediente<
  T extends { closed: boolean; opens_at: string | null; closes_at: string | null },
>(linha: T | null | undefined): linha is T & { opens_at: string; closes_at: string } {
  return !!linha && !linha.closed && !!linha.opens_at && !!linha.closes_at;
}

function weekdayFromISO(dateISO: string): number {
  // dia da semana de data pura, sem depender do fuso (relógio da loja)
  return diaDaSemana(dateISO);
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
  // data inválida (ex.: parâmetro de URL malformado) = grade padrão, não erro
  if (!dataValida(dateISO)) return { ...DEFAULT_HOURS };
  const wd = weekdayFromISO(dateISO);
  const bh = rows.find((r) => r.weekday === wd);
  if (!diaTemExpediente(bh)) return { ...DEFAULT_HOURS };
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
  // a semana cobre os 7 dias da semana, qualquer que seja o 1º dia: a união
  // não depende da data nem do fuso de quem roda
  void weekStart;
  for (let wd = 0; wd < 7; wd++) {
    const bh = rows.find((r) => r.weekday === wd);
    if (!diaTemExpediente(bh)) continue;
    const { startHour, endHour } = normalize(bh.opens_at, bh.closes_at);
    if (startHour < minStart) minStart = startHour;
    if (endHour > maxEnd) maxEnd = endHour;
  }
  if (maxEnd <= minStart) return { ...DEFAULT_HOURS };
  return { startHour: minStart, endHour: maxEnd };
}
