import type { GoogleCalendarState } from "@/lib/contracts/google-calendar.contract";

/**
 * Extraído do arquivo do componente para satisfazer
 * `react-refresh/only-export-components`: um arquivo de componente que também
 * exporta função/constante derruba o Fast Refresh do módulo inteiro.
 */
export const GOOGLE_STATE_LABELS: Record<GoogleCalendarState, string> = {
  NOT_CONNECTED: "Não conectado",
  CONNECTING: "Conectando…",
  CONNECTED: "Conectado",
  SYNCING: "Sincronizando…",
  ATTENTION_REQUIRED: "Atenção necessária",
  TOKEN_EXPIRED: "Autorização expirada",
  ERROR: "Erro na sincronização",
  DISCONNECTED: "Desconectado",
};
