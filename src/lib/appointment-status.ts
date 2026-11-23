import { AppointmentStatus } from "@/integrations/supabase/types-helpers";
import { Clock, CheckCircle2, UserCheck, CheckCircle, XCircle, AlertCircle } from "lucide-react";

/**
 * Status de EXIBIÇÃO de um agendamento.
 *
 * O enum `appointment_status` do banco tem exatamente cinco valores:
 * `pending | confirmed | completed | canceled | no_show`
 * (`supabase/migrations` → `CREATE TYPE public.appointment_status`).
 *
 * `arrived` NÃO é um desses valores: é um estado DERIVADO de
 * `status = "confirmed"` + `checked_in_at` preenchido. A coluna existe e é a
 * mesma usada por `agenda-v2.functions.ts` no check-in.
 *
 * `in_progress` foi REMOVIDO. Não existe valor de enum nem coluna que o
 * represente. Ele vivia aqui atrás de um `as any`, e o botão que gravava
 * `status: "in_progress"` era recusado pelo Postgres — o atendimento nunca saía
 * de "chegou" e nunca chegava em "concluído". Manter o estado no mapa seria
 * prometer algo que o banco não sabe guardar.
 */
export type UiAppointmentStatus = AppointmentStatus | "arrived";

export type AppointmentStatusDef = {
  status: UiAppointmentStatus;
  label: string;
  icon: typeof Clock;
  colorClass: string;
  bgClass: string;
  borderClass: string;
  textClass: string;
};

export const APPOINTMENT_STATUS_DEFS: Record<UiAppointmentStatus, AppointmentStatusDef> = {
  pending: {
    status: "pending",
    label: "Aguardando",
    icon: Clock,
    colorClass: "text-amber-500",
    bgClass: "bg-amber-50 dark:bg-amber-500/10",
    borderClass: "border-amber-200 dark:border-amber-500/30",
    textClass: "text-amber-900 dark:text-amber-100",
  },
  confirmed: {
    status: "confirmed",
    label: "Confirmado",
    icon: CheckCircle2,
    colorClass: "text-blue-500",
    bgClass: "bg-blue-50 dark:bg-blue-500/10",
    borderClass: "border-blue-200 dark:border-blue-500/30",
    textClass: "text-blue-900 dark:text-blue-100",
  },
  arrived: {
    status: "arrived",
    label: "Cliente chegou",
    icon: UserCheck,
    colorClass: "text-indigo-500",
    bgClass: "bg-indigo-50 dark:bg-indigo-500/10",
    borderClass: "border-indigo-200 dark:border-indigo-500/30",
    textClass: "text-indigo-900 dark:text-indigo-100",
  },
  completed: {
    status: "completed",
    label: "Finalizado",
    icon: CheckCircle,
    colorClass: "text-emerald-500",
    bgClass: "bg-emerald-50 dark:bg-emerald-500/10",
    borderClass: "border-emerald-200 dark:border-emerald-500/30",
    textClass: "text-emerald-900 dark:text-emerald-100",
  },
  canceled: {
    status: "canceled",
    label: "Cancelado",
    icon: XCircle,
    colorClass: "text-gray-500",
    bgClass: "bg-gray-50 dark:bg-gray-500/5",
    borderClass: "border-gray-200 dark:border-gray-500/20",
    textClass: "text-gray-500 dark:text-gray-400",
  },
  no_show: {
    status: "no_show",
    label: "No-show",
    icon: AlertCircle,
    colorClass: "text-rose-500",
    bgClass: "bg-rose-50 dark:bg-rose-500/10",
    borderClass: "border-rose-200 dark:border-rose-500/30",
    textClass: "text-rose-900 dark:text-rose-100",
  },
};

function isUiStatus(value: string): value is UiAppointmentStatus {
  return Object.prototype.hasOwnProperty.call(APPOINTMENT_STATUS_DEFS, value);
}

/**
 * Status de exibição a partir do que o banco guarda.
 * `checked_in_at` preenchido em um agendamento confirmado vira "cliente chegou".
 */
export function toUiStatus(
  status: AppointmentStatus | string,
  checkedInAt?: string | null,
): UiAppointmentStatus {
  if (checkedInAt && (status === "confirmed" || status === "pending")) return "arrived";
  return isUiStatus(status) ? status : "pending";
}

/** Normalizador tolerante: valor desconhecido cai em "pending" em vez de quebrar a tela. */
export function getStatusDef(status: string): AppointmentStatusDef {
  return isUiStatus(status) ? APPOINTMENT_STATUS_DEFS[status] : APPOINTMENT_STATUS_DEFS["pending"];
}
