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
    colorClass: "text-status-aviso-fg",
    bgClass: "bg-status-aviso-bg",
    borderClass: "border-status-aviso/40",
    textClass: "text-status-aviso-fg",
  },
  confirmed: {
    status: "confirmed",
    label: "Confirmado",
    icon: CheckCircle2,
    colorClass: "text-status-info-fg",
    bgClass: "bg-status-info-bg",
    borderClass: "border-status-info/40",
    textClass: "text-status-info-fg",
  },
  arrived: {
    status: "arrived",
    // os mesmos nomes dos selos do Dia, da Semana e de Hoje (B3 §1.1)
    label: "Chegou",
    icon: UserCheck,
    colorClass: "text-status-chegou-fg",
    bgClass: "bg-status-chegou-bg",
    borderClass: "border-status-chegou/40",
    textClass: "text-status-chegou-fg",
  },
  completed: {
    status: "completed",
    label: "Finalizado",
    icon: CheckCircle,
    colorClass: "text-status-sucesso-fg",
    bgClass: "bg-status-sucesso-bg",
    borderClass: "border-status-sucesso/40",
    textClass: "text-status-sucesso-fg",
  },
  canceled: {
    status: "canceled",
    label: "Cancelado",
    icon: XCircle,
    colorClass: "text-status-neutro-fg",
    bgClass: "bg-status-neutro-bg",
    borderClass: "border-status-neutro/40",
    textClass: "text-status-neutro-fg",
  },
  no_show: {
    status: "no_show",
    label: "Faltou",
    icon: AlertCircle,
    colorClass: "text-status-faltou-fg",
    bgClass: "bg-status-faltou-bg",
    borderClass: "border-status-faltou/40",
    textClass: "text-status-faltou-fg",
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
