/**
 * Formatação de data/hora para MENSAGEM AO CLIENTE.
 *
 * O servidor roda em UTC. `toLocaleString("pt-BR")` sem `timeZone` formata em
 * UTC e manda o cliente para o horário errado: um atendimento das 14:00 em São
 * Paulo vira "17:00" na mensagem — e, perto da meia-noite, muda o dia também.
 * Já aconteceu no worker de lembretes e estava em mais seis lugares que falam
 * direto com o cliente (push, confirmação e remarcação por WhatsApp).
 *
 * `DEFAULT_TZ` vale para 100% das lojas hoje (`shops.timezone` tem esse default
 * e nenhuma loja divergiu). Onde o fuso da loja já estiver carregado, passe-o:
 * o parâmetro existe justamente para não precisar de consulta extra.
 */
export const DEFAULT_TZ = "America/Sao_Paulo";

/** "27/08/2026 14:30" */
export function formatDateTimeLocal(iso: string | Date, tz: string = DEFAULT_TZ): string {
  return new Date(iso).toLocaleString("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: tz,
  });
}

/** "14:30" */
export function formatTimeLocal(iso: string | Date, tz: string = DEFAULT_TZ): string {
  return new Date(iso).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: tz,
  });
}

/** "27/08/2026" */
export function formatDateLocal(iso: string | Date, tz: string = DEFAULT_TZ): string {
  return new Date(iso).toLocaleDateString("pt-BR", { timeZone: tz });
}
