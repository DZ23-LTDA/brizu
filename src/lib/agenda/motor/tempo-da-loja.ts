/**
 * Tempo da loja para o motor de horários: regras puras (sem rede nem banco), no fuso da loja.
 * Datas YYYY-MM-DD são locais à loja; instantes são epoch em milissegundos.
 */
import { diaTemExpediente } from "@/lib/agenda/expediente/business-hours";
import { diaDaSemana } from "@/lib/shop-clock";

export type LinhaExpediente = {
  weekday: number;
  opens_at: string | null;
  closes_at: string | null;
  break_start?: string | null;
  break_end?: string | null;
  closed: boolean;
};

/** Horário especial de uma data (véspera, feriado): substitui o da semana só naquele dia. */
export type DiaEspecial = {
  /** YYYY-MM-DD, local à loja */
  dia: string;
  opens_at: string;
  closes_at: string;
  break_start?: string | null;
  break_end?: string | null;
};

/** A linha de brizu_horarios_especiais como o banco a devolve. */
export type LinhaEspecialDoBanco = {
  dia: string;
  abre: string;
  fecha: string;
  pausa_inicio: string | null;
  pausa_fim: string | null;
};

/** A leitura da equipe traz também a data removida (sem horário, só com a versão): não conta. */
export function especiaisDoBanco(
  linhas: ReadonlyArray<LinhaEspecialDoBanco | { abre: null }>,
): DiaEspecial[] {
  return linhas
    .filter((l): l is LinhaEspecialDoBanco => !!l.abre)
    .map((l) => ({
      dia: l.dia,
      opens_at: l.abre,
      closes_at: l.fecha,
      break_start: l.pausa_inicio,
      break_end: l.pausa_fim,
    }));
}

/**
 * A linha do expediente que vale numa data: o horário especial dela, se houver (abre inclusive um dia
 * fechado na semana); senão, a da semana. Dia fechado (feriado, "Outro dia fechado") é bloqueio e vence
 * por fora daqui.
 */
export function linhaDoDia(
  dateISO: string,
  semana: readonly LinhaExpediente[],
  especiais: readonly DiaEspecial[] = [],
): LinhaExpediente | undefined {
  const weekday = diaDaSemana(dateISO);
  const especial = especiais.find((e) => e.dia === dateISO);
  if (!especial) return semana.find((h) => h.weekday === weekday);
  const { opens_at, closes_at, break_start, break_end } = especial;
  return { weekday, opens_at, closes_at, break_start, break_end, closed: false };
}

/**
 * Um formatador por fuso, reaproveitado: criar um Intl.DateTimeFormat custa muito mais que usá-lo,
 * e a remarcação confere cada horário da grade. Fuso inválido lança e não fica guardado.
 */
const formatadores = new Map<string, Intl.DateTimeFormat>();

function formatadorDoFuso(timeZone: string): Intl.DateTimeFormat {
  let formatador = formatadores.get(timeZone);
  if (!formatador) {
    formatador = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatadores.set(timeZone, formatador);
  }
  return formatador;
}

/** Data local (YYYY-MM-DD) de um instante no fuso da loja. */
function dataLocalDoInstante(epoch: number, timeZone: string): string {
  const partes = formatadorDoFuso(timeZone).formatToParts(new Date(epoch));
  const valor = (tipo: "year" | "month" | "day") => partes.find((p) => p.type === tipo)?.value;
  return `${valor("year")}-${valor("month")}-${valor("day")}`;
}

export function addLocalDays(dateISO: string, days: number): string {
  const [year, month, day] = dateISO.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    formatadorDoFuso(timeZone);
    return true;
  } catch {
    return false;
  }
}

export function zonedLocalEpoch(dateISO: string, hhmm: string, timeZone: string): number | null {
  const [year, month, day] = dateISO.split("-").map(Number);
  const [hour, minute] = hhmm.split(":").map(Number);
  const targetWallClock = Date.UTC(year, month - 1, day, hour, minute, 0);
  const formatter = formatadorDoFuso(timeZone);

  const partsAt = (epoch: number) => {
    const values = Object.fromEntries(
      formatter
        .formatToParts(new Date(epoch))
        .filter((part) => part.type !== "literal")
        .map((part) => [part.type, Number(part.value)]),
    );
    return {
      year: values.year,
      month: values.month,
      day: values.day,
      hour: values.hour,
      minute: values.minute,
      second: values.second,
    };
  };

  let candidate = targetWallClock;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const represented = partsAt(candidate);
    const representedWallClock = Date.UTC(
      represented.year,
      represented.month - 1,
      represented.day,
      represented.hour,
      represented.minute,
      represented.second,
    );
    candidate += targetWallClock - representedWallClock;
  }

  const final = partsAt(candidate);
  return final.year === year &&
    final.month === month &&
    final.day === day &&
    final.hour === hour &&
    final.minute === minute
    ? candidate
    : null;
}

/**
 * O horário [inicio, fim) cabe no expediente da loja? ESPELHO da conferência
 * de reschedule_appointment_authorized (migração 20261124002030); os casos de
 * tests/sql/cliente-remarca-expediente.sql valem para os dois
 * (tests/unit/remarcar-expediente.test.ts):
 *   - o dia local do início e o dia anterior (expediente que passa da
 *     meia-noite pertence ao dia em que abre);
 *   - dia aberto (diaTemExpediente); fecha <= abre: fecha no dia seguinte;
 *   - o horário inteiro entre abrir e fechar, sem encostar na pausa (pausa
 *     que passa da meia-noite vai para o dia seguinte, como no motor).
 */
export function cabeNoExpediente(
  linhas: readonly LinhaExpediente[],
  inicio: number,
  fim: number,
  timeZone: string,
  especiais: readonly DiaEspecial[] = [],
): boolean {
  if (!isValidTimeZone(timeZone) || !(fim > inicio)) return false;
  const diaLocal = dataLocalDoInstante(inicio, timeZone);
  for (const dia of [diaLocal, addLocalDays(diaLocal, -1)]) {
    const bh = linhaDoDia(dia, linhas, especiais);
    if (!diaTemExpediente(bh)) continue;
    // horário de parede que não existe no fuso (salto do horário de verão): o
    // dia não vale. MESMA lista de horários conferida pelo banco.
    const amanha = addLocalDays(dia, 1);
    const paredes: Array<[string, string]> = [
      [dia, bh.opens_at],
      [dia, bh.closes_at],
      [amanha, bh.closes_at],
      [dia, bh.break_start ?? bh.opens_at],
      [amanha, bh.break_start ?? bh.opens_at],
      [dia, bh.break_end ?? bh.opens_at],
      [amanha, bh.break_end ?? bh.opens_at],
      [amanha, "00:00"],
    ];
    if (paredes.some(([d, h]) => zonedLocalEpoch(d, h, timeZone) === null)) continue;
    const abre = zonedLocalEpoch(dia, bh.opens_at, timeZone);
    let fecha = zonedLocalEpoch(dia, bh.closes_at, timeZone);
    if (abre === null || fecha === null) continue;
    if (fecha <= abre) fecha = zonedLocalEpoch(addLocalDays(dia, 1), bh.closes_at, timeZone);
    if (fecha === null || inicio < abre || fim > fecha) continue;
    if (bh.break_start && bh.break_end) {
      const fimDoDia = zonedLocalEpoch(addLocalDays(dia, 1), "00:00", timeZone);
      let pi = zonedLocalEpoch(dia, bh.break_start, timeZone);
      if (pi !== null && fimDoDia !== null && fecha > fimDoDia && pi < abre) {
        pi = zonedLocalEpoch(addLocalDays(dia, 1), bh.break_start, timeZone);
      }
      let pf = zonedLocalEpoch(dia, bh.break_end, timeZone);
      if (pi !== null && pf !== null && pf <= pi) {
        pf = zonedLocalEpoch(addLocalDays(dia, 1), bh.break_end, timeZone);
      }
      if (pi === null || pf === null) continue;
      if (inicio < pf && fim > pi) continue;
    }
    return true;
  }
  return false;
}
