import type { UiAppointmentStatus } from "@/lib/appointment-status";

// Shell = background + border only. Text colors are applied explicitly
// (#111827 / #374151) so contrast stays WCAG AA in light mode regardless
// of the status color. Dark-mode shells keep their own lighter text tokens.
export const STATUS_SHELL: Record<UiAppointmentStatus, string> = {
  pending: "bg-status-aviso-bg border-status-aviso",
  confirmed: "bg-status-info-bg border-status-info",
  arrived: "bg-status-chegou-bg border-status-chegou",
  completed: "bg-status-sucesso-bg border-status-sucesso",
  canceled: "bg-status-neutro-bg border-status-neutro",
  no_show: "bg-status-faltou-bg border-status-faltou",
};

export const STATUS_TEXT: Record<UiAppointmentStatus, string> = {
  pending: "text-status-aviso-fg",
  confirmed: "text-status-info-fg",
  arrived: "text-status-chegou-fg",
  completed: "text-status-sucesso-fg",
  canceled: "text-status-neutro-fg",
  no_show: "text-status-faltou-fg",
};
