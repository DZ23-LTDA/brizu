/**
 * A regra ÚNICA do horário de funcionamento de um dia (F20). Quem lê ou grava `business_hours` pergunta aqui:
 * a grade da Agenda, a tela de Horário, o salvar em lote, o copiar horário, o onboarding, os modelos, o importador
 * do marketplace, o SEO e a Sofia. O banco espelha a mesma regra no CHECK business_hours_duracao_check
 * (20261124003030); tests/unit/horario-valido.test.ts lê os casos de tests/sql/horario-do-dia.sql e confere que
 * os dois lados dizem o mesmo.
 *
 * Dia ABERTO com abertura e fechamento:
 * - fecha DEPOIS de abre: o mesmo dia (09:00 às 19:00);
 * - fecha ANTES de abre: termina no DIA SEGUINTE (18:00 às 02:00) — é como o motor de horários e o banco já
 *   tratam (availability.server.ts, private.brizu_no_expediente);
 * - fecha às 00:00: a meia-noite (09:00 às 00:00); 00:00 às 00:00 é o dia inteiro (24 h);
 * - fecha IGUAL a abre (exceto 00:00 às 00:00): não diz quando fecha — duração zero, inválido.
 * Dia fechado, ou sem as duas horas, não passa por esta regra.
 */

export type HorarioDoDia = {
  closed: boolean;
  opens_at: string | null;
  closes_at: string | null;
};

export type SituacaoDoDia =
  | { tipo: "fechado" }
  /** aberto sem uma das duas horas: não tem expediente (quem grava exige as duas) */
  | { tipo: "incompleto" }
  /** abertura igual ao fechamento (fora 00:00/00:00): inválido */
  | { tipo: "duracao_zero" }
  /** abre e fecha no mesmo dia; fechaMin pode ser 1440 (meia-noite) */
  | { tipo: "mesmo_dia"; abreMin: number; fechaMin: number }
  /** fecha antes de abrir: termina no dia seguinte, às `fechaMin` (0 < fechaMin < abreMin) */
  | { tipo: "vira_o_dia"; abreMin: number; fechaMin: number };

export const MENSAGEM_DURACAO_ZERO =
  "A abertura e o fechamento não podem ser o mesmo horário. Para fechar à meia-noite use 00:00; para fechar de madrugada use o horário do dia seguinte (por exemplo, 02:00).";
export const AVISO_VIRA_O_DIA = "Fecha depois da meia-noite (no dia seguinte).";

/** "HH:MM" ou "HH:MM:SS" em minutos desde a meia-noite; null se não for hora válida */
export function minutosDoHorario(valor: string | null | undefined): number | null {
  if (typeof valor !== "string") return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(valor.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function situacaoDoDia(h: HorarioDoDia | null | undefined): SituacaoDoDia {
  if (!h || h.closed) return { tipo: "fechado" };
  const abre = minutosDoHorario(h.opens_at);
  const fecha = minutosDoHorario(h.closes_at);
  if (abre === null || fecha === null) return { tipo: "incompleto" };
  if (fecha === 0) return { tipo: "mesmo_dia", abreMin: abre, fechaMin: 1440 };
  if (fecha === abre) return { tipo: "duracao_zero" };
  if (fecha > abre) return { tipo: "mesmo_dia", abreMin: abre, fechaMin: fecha };
  return { tipo: "vira_o_dia", abreMin: abre, fechaMin: fecha };
}

/** o dia pode ser gravado? (só a duração zero não pode) */
export function horarioDoDiaValido(h: HorarioDoDia | null | undefined): boolean {
  return situacaoDoDia(h).tipo !== "duracao_zero";
}

/** o dia termina depois da meia-noite? */
export function viraODia(h: HorarioDoDia | null | undefined): boolean {
  return situacaoDoDia(h).tipo === "vira_o_dia";
}
