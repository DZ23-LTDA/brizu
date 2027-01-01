import { situacaoDoDia } from "@/lib/agenda/expediente/horario-valido";
import { dataValida, diaDaSemana } from "@/lib/shop-clock";
import type { DiaEspecial } from "@/lib/agenda/motor/tempo-da-loja";
// Fonte única para "intervalo visível da grade" (Agenda Dia/Semana, etc).
// Lê linhas da tabela business_hours (weekday 0=Dom..6=Sáb) e devolve
// startHour/endHour já normalizados — mesma regra do tISO() em
// availability.server.ts: closes_at "00:00" = 24h (fechamento à meia-noite).
// Expediente que passa da meia-noite (18:00 às 02:00, F20): o dia mostra de 18:00 até 24:00 e o DIA SEGUINTE
// mostra a madrugada (de 00:00 até 02:00), porque é lá que a recepção procura o cliente das 01:00. A regra de
// quando o dia vira está em horario-valido.ts. Dia com abertura igual ao fechamento (inválido) não entra na
// grade: cai na grade padrão, nunca numa grade de 1 h.

export type BusinessHourRow = {
  weekday: number;
  opens_at: string | null;
  closes_at: string | null;
  closed: boolean;
  break_start?: string | null;
  break_end?: string | null;
};

const DEFAULT_HOURS = { startHour: 9, endHour: 19 } as const;

/**
 * Regra única de "dia com expediente": existe a linha, não está marcada como
 * fechada, tem abertura e fechamento e a abertura não é igual ao fechamento. Usada pela grade da Agenda, pelo motor
 * de horários (availability.server.ts) e pelos dias fechados do calendário.
 */
export function diaTemExpediente<
  T extends { closed: boolean; opens_at: string | null; closes_at: string | null },
>(linha: T | null | undefined): linha is T & { opens_at: string; closes_at: string } {
  // abertura IGUAL ao fechamento (fora 00:00 às 00:00) não diz quando fecha: sem expediente neste dia (F20, a
  // mesma regra do banco: private.brizu_no_expediente e brizu_remarcar_nucleo, migração 20261124003035)
  return (
    !!linha &&
    !linha.closed &&
    !!linha.opens_at &&
    !!linha.closes_at &&
    situacaoDoDia(linha).tipo !== "duracao_zero"
  );
}

function weekdayFromISO(dateISO: string): number {
  // dia da semana de data pura, sem depender do fuso (relógio da loja)
  return diaDaSemana(dateISO);
}

type Faixa = { startHour: number; endHour: number };

/** a faixa que o PRÓPRIO dia ocupa na grade (até 24:00 quando vira o dia); null se não tem expediente válido */
function faixaDoProprioDia(bh: BusinessHourRow | undefined): Faixa | null {
  const dia = situacaoDoDia(bh);
  if (dia.tipo === "mesmo_dia") {
    return { startHour: Math.floor(dia.abreMin / 60), endHour: Math.ceil(dia.fechaMin / 60) };
  }
  if (dia.tipo === "vira_o_dia") return { startHour: Math.floor(dia.abreMin / 60), endHour: 24 };
  return null;
}

/** a madrugada que o dia ANTERIOR deixou neste (de 00:00 até o fechamento dele); null se não virou */
function faixaDaMadrugada(anterior: BusinessHourRow | undefined): Faixa | null {
  const dia = situacaoDoDia(anterior);
  if (dia.tipo !== "vira_o_dia") return null;
  return { startHour: 0, endHour: Math.max(1, Math.ceil(dia.fechaMin / 60)) };
}

function uniao(faixas: Array<Faixa | null>): Faixa | null {
  const ok = faixas.filter((f): f is Faixa => f !== null);
  if (ok.length === 0) return null;
  return {
    startHour: Math.min(...ok.map((f) => f.startHour)),
    endHour: Math.max(...ok.map((f) => f.endHour)),
  };
}

/**
 * As linhas da semana como valem nas datas exibidas: a data com horário especial troca a linha do dia da
 * semana dela (e abre um dia fechado). \`datas\` são poucas (o dia e a véspera, ou a semana exibida).
 */
export function comEspeciais(
  rows: BusinessHourRow[],
  especiais: readonly DiaEspecial[],
  datas: readonly string[],
): BusinessHourRow[] {
  return datas.reduce((linhas, data) => {
    const e = especiais.find((x) => x.dia === data);
    if (!e) return linhas;
    const weekday = diaDaSemana(data);
    const linha = {
      weekday,
      opens_at: e.opens_at,
      closes_at: e.closes_at,
      closed: false,
      break_start: e.break_start ?? null,
      break_end: e.break_end ?? null,
    };
    return [...linhas.filter((r) => r.weekday !== weekday), linha];
  }, rows);
}

export function computeDayHours(rows: BusinessHourRow[], dateISO: string): Faixa {
  // data inválida (ex.: parâmetro de URL malformado) = grade padrão, não erro
  if (!dataValida(dateISO)) return { ...DEFAULT_HOURS };
  const wd = weekdayFromISO(dateISO);
  const faixa = uniao([
    faixaDoProprioDia(rows.find((r) => r.weekday === wd)),
    faixaDaMadrugada(rows.find((r) => r.weekday === (wd + 6) % 7)),
  ]);
  return faixa ?? { ...DEFAULT_HOURS };
}

// Para a aba "Semana" precisamos de UMA grade que comporte todos os 7 dias.
// Calculamos a união: menor abertura entre os dias abertos (a madrugada de um dia que virou conta no seguinte),
// maior fechamento. Se a semana inteira estiver fechada, cai no default.
export function computeWeekHours(rows: BusinessHourRow[], weekStart: Date): Faixa {
  // a semana cobre os 7 dias da semana, qualquer que seja o 1º dia: a união
  // não depende da data nem do fuso de quem roda
  void weekStart;
  const faixas: Array<Faixa | null> = [];
  for (let wd = 0; wd < 7; wd++) {
    faixas.push(faixaDoProprioDia(rows.find((r) => r.weekday === wd)));
    faixas.push(faixaDaMadrugada(rows.find((r) => r.weekday === (wd + 6) % 7)));
  }
  return uniao(faixas) ?? { ...DEFAULT_HOURS };
}

/** os dias (0 = domingo) abertos com abertura igual ao fechamento: a tela de Horário pede para corrigir */
export function diasComHorarioInvalido(rows: BusinessHourRow[]): number[] {
  return rows
    .filter((r) => situacaoDoDia(r).tipo === "duracao_zero")
    .map((r) => r.weekday)
    .sort((a, b) => a - b);
}
