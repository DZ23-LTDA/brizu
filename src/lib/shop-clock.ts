/**
 * Relógio da loja: o único lugar que sabe "que dia é" e "que horas são" na loja.
 *
 * Correção 5 do diagnóstico de desemaranho. Antes, o "hoje na loja" era tirado
 * pelo truque `new Date(d.toLocaleString("en-US", { timeZone }))` + `toISOString()`,
 * que só acerta quando o processo roda em UTC; o dia da semana de uma data saía
 * de `new Date("...T12:00:00-03:00").getDay()`, que depende do fuso do processo.
 *
 * Aqui tudo é feito com `Intl` (instante → dia/hora no fuso pedido) ou com
 * aritmética de calendário em UTC (data pura → dia da semana, soma de dias),
 * que não dependem do fuso de quem roda o código.
 *
 * O fuso é sempre dito por quem chama (não há padrão): o da loja (`shops.timezone`) ou, no que é da
 * plataforma, FUSO_PLATAFORMA. `tests/unit/fechadura-do-fuso.test.ts` varre o `src` e cobra isso.
 */
import { DEFAULT_TZ } from "@/lib/comum/datetime";

export { DEFAULT_TZ as FUSO_PLATAFORMA };

/**
 * O relógio da loja da tela. Enquanto a loja carrega (null) não há dado dela para mostrar; as contas de "hoje"
 * feitas nesse intervalo usam o relógio da plataforma e são refeitas quando ela chega. A coluna é exigida no
 * tipo: uma leitura que esqueceu de pedir `timezone` não compila.
 */
export function relogioDaLoja(shop: { timezone: string } | null | undefined): string {
  return shop?.timezone ?? DEFAULT_TZ;
}

const DATA_PURA = /^(\d{4})-(\d{2})-(\d{2})$/;

const formatadoresCompletos = new Map<string, Intl.DateTimeFormat>();
function formatadorCompleto(fuso: string): Intl.DateTimeFormat {
  let f = formatadoresCompletos.get(fuso);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: fuso,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatadoresCompletos.set(fuso, f);
  }
  return f;
}

/** "AAAA-MM-DD" que existe no calendário (recusa 2026-02-31, mês 13, ano < 1000). */
export function dataValida(dataISO: string): boolean {
  const m = DATA_PURA.exec(dataISO);
  if (!m) return false;
  const [a, mes, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (a < 1000) return false;
  const dt = new Date(Date.UTC(a, mes - 1, d));
  return dt.getUTCFullYear() === a && dt.getUTCMonth() === mes - 1 && dt.getUTCDate() === d;
}

function partes(dataISO: string): [number, number, number] {
  if (!dataValida(dataISO)) throw new Error(`data inválida: ${dataISO}`);
  const m = DATA_PURA.exec(dataISO)!;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Dia de calendário ("2026-11-27") do instante, no fuso dado. */
export function diaNaLoja(instante: Date | string | number, fuso: string): string {
  // por partes: o formato padrão de um locale não é contrato (varia por ICU)
  const p = formatadorCompleto(fuso).formatToParts(new Date(instante));
  const v = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${v("year")}-${v("month")}-${v("day")}`;
}

/** Hoje na loja ("2026-11-27"). */
export function hojeNaLoja(agora: Date, fuso: string): string {
  return diaNaLoja(agora, fuso);
}

/** Dia da semana (0=domingo … 6=sábado) de uma data pura — não depende de fuso. */
export function diaDaSemana(dataISO: string): number {
  const [a, m, d] = partes(dataISO);
  return new Date(Date.UTC(a, m - 1, d)).getUTCDay();
}

/** Primeiro dia do mês de uma data pura ("2026-12-08" → "2026-12-01"). */
export function inicioDoMes(dataISO: string): string {
  const [a, m] = partes(dataISO);
  return new Date(Date.UTC(a, m - 1, 1)).toISOString().slice(0, 10);
}

/** Primeiro dia do mês seguinte ("2026-12-08" → "2027-01-01"). */
export function inicioDoMesSeguinte(dataISO: string): string {
  const [a, m] = partes(dataISO);
  return new Date(Date.UTC(a, m, 1)).toISOString().slice(0, 10);
}

/** Soma (ou subtrai) dias de calendário a uma data pura. */
export function somarDias(dataISO: string, dias: number): string {
  const [a, m, d] = partes(dataISO);
  return new Date(Date.UTC(a, m - 1, d + dias)).toISOString().slice(0, 10);
}

/** Diferença (minutos) entre a hora local do fuso e UTC no instante dado. */
function deslocamentoMin(instante: number, fuso: string): number {
  const p = formatadorCompleto(fuso).formatToParts(new Date(instante));
  const v = (t: string) => Number(p.find((x) => x.type === t)?.value);
  const comoUtc = Date.UTC(
    v("year"),
    v("month") - 1,
    v("day"),
    v("hour") % 24,
    v("minute"),
    v("second"),
  );
  return Math.round((comoUtc - Math.floor(instante / 1000) * 1000) / 60_000);
}

/**
 * Instante de "dataISO hh:mm" no relógio da loja (ex.: o início do dia na
 * loja, para consultar agendamentos). Não usa o fuso de quem roda o código.
 */
export function instanteNaLoja(dataISO: string, hhmm: string, fuso: string): Date {
  const [a, m, d] = partes(dataISO);
  // hora 0–23 e minuto 0–59 (sem rolar 10:75 para 11:15)
  const hm = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!hm) throw new Error(`hora inválida: ${hhmm}`);
  const ingenuo = Date.UTC(a, m - 1, d, Number(hm[1]), Number(hm[2]));
  let t = ingenuo - deslocamentoMin(ingenuo, fuso) * 60_000;
  // perto de mudança de horário, o deslocamento no instante final pode diferir
  const ajuste = deslocamentoMin(t, fuso);
  t = ingenuo - ajuste * 60_000;
  return new Date(t);
}

/**
 * Instante de "dataISO + minutos desde a meia-noite" no relógio da loja (minutos
 * além de 24 h caem no dia seguinte). Usado pela grade da Agenda.
 */
export function instanteNaLojaMinutos(dataISO: string, minutos: number, fuso: string): Date {
  if (!Number.isInteger(minutos)) throw new Error(`minutos inválidos: ${minutos}`);
  const dias = Math.floor(minutos / 1440);
  const resto = minutos - dias * 1440;
  const hh = String(Math.floor(resto / 60)).padStart(2, "0");
  const mm = String(resto % 60).padStart(2, "0");
  return instanteNaLoja(somarDias(dataISO, dias), `${hh}:${mm}`, fuso);
}

/** Rótulo de uma data pura ("qui., 27"), sem depender do fuso do navegador. */
export function rotuloDia(
  dataISO: string,
  opcoes: Intl.DateTimeFormatOptions = { weekday: "short", day: "2-digit" },
): string {
  // meio-dia UTC: o mesmo dia de calendário em qualquer fuso próximo
  const [a, m, d] = partes(dataISO);
  return new Date(Date.UTC(a, m - 1, d, 12)).toLocaleDateString("pt-BR", {
    ...opcoes,
    timeZone: "UTC",
  });
}

/** Hora local (0–23) do instante, no fuso dado. */
export function horaNaLoja(instante: Date | string | number, fuso: string): number {
  const parte = formatadorCompleto(fuso)
    .formatToParts(new Date(instante))
    .find((p) => p.type === "hour");
  const h = Number(parte?.value);
  if (!Number.isFinite(h)) throw new Error("hora indisponível no fuso " + fuso);
  // "24" em runtimes antigos à meia-noite
  return h % 24;
}

/** "HH:MM" (24 h) do instante, no fuso dado. */
export function horarioNaLoja(instante: Date | string | number, fuso: string): string {
  const p = formatadorCompleto(fuso).formatToParts(new Date(instante));
  const v = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  const h = Number(v("hour"));
  if (!Number.isFinite(h) || v("minute") === "")
    throw new Error("horário indisponível no fuso " + fuso);
  return `${String(h % 24).padStart(2, "0")}:${v("minute")}`;
}
