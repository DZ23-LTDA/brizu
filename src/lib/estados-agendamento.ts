/**
 * Estados de agendamento: a tabela única (correção 3 do diagnóstico de
 * desemaranho). Antes, cada tela e cada rotina repetia a sua lista — positiva
 * (["pending", "confirmed"]), negativa ("(canceled,no_show)") ou uma terceira
 * — sem contrato com o banco.
 *
 * Contrato com o banco: o enum `appointment_status` e a regra de "ocupa o
 * horário" das RPCs de reserva (`status NOT IN ('canceled', 'no_show')`, schema
 * inicial e dz23_validate_public_booking). O teste
 * tests/unit/estados-agendamento.test.ts confere os dois.
 */
import type { Database } from "@/integrations/supabase/types";

export type StatusAgendamento = Database["public"]["Enums"]["appointment_status"];

/** Todos os estados, na ordem do ciclo de vida. */
export const STATUS_AGENDAMENTO = [
  "pending",
  "confirmed",
  "completed",
  "canceled",
  "no_show",
] as const satisfies readonly StatusAgendamento[];

/** Não ocupa o horário (o horário volta a ficar livre). Igual ao SQL. */
export const LIBERA_HORARIO = [
  "canceled",
  "no_show",
] as const satisfies readonly StatusAgendamento[];

/** Ocupa o horário na agenda (motor de horários, conflito de reserva). */
export const OCUPA_HORARIO = [
  "pending",
  "confirmed",
  "completed",
] as const satisfies readonly StatusAgendamento[];

/** Ainda vai acontecer: recebe lembrete, aparece em "próximos", aceita ação. */
export const EM_ABERTO = ["pending", "confirmed"] as const satisfies readonly StatusAgendamento[];

/** Encerrado: não aceita mais ação (concluir, cancelar, remarcar). */
export const ENCERRADO = [
  "completed",
  "canceled",
  "no_show",
] as const satisfies readonly StatusAgendamento[];

// Cobertura em tempo de compilação: um valor novo no enum do banco sem grupo
// quebra o typecheck aqui (os dois pares de grupos têm de cobrir o enum).
type SemGrupoHorario = Exclude<
  StatusAgendamento,
  (typeof OCUPA_HORARIO)[number] | (typeof LIBERA_HORARIO)[number]
>;
type SemGrupoAcao = Exclude<
  StatusAgendamento,
  (typeof EM_ABERTO)[number] | (typeof ENCERRADO)[number]
>;
export const COBERTURA_DOS_GRUPOS: [SemGrupoHorario, SemGrupoAcao] extends [never, never]
  ? true
  : never = true;

/** Filtro PostgREST para `.not("status", "in", ...)` = só os que ocupam o horário. */
export const FILTRO_LIBERA_HORARIO = `(${LIBERA_HORARIO.join(",")})`;

const em = (lista: readonly string[]) => (s: string | null | undefined) => !!s && lista.includes(s);

export const ocupaHorario = em(OCUPA_HORARIO);
/** Libera o horário (cancelado ou falta). Lista positiva: estado desconhecido NÃO libera. */
export const liberaHorario = em(LIBERA_HORARIO);
export const emAberto = em(EM_ABERTO);
export const encerrado = em(ENCERRADO);
