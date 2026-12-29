/**
 * Textos das notificações push. O leitor de tela lê o título e o corpo em voz
 * alta: o título diz em PALAVRAS o que aconteceu (sem desenho no começo, que
 * seria lido antes delas) e o corpo separa os dados por vírgula, não por símbolo.
 * Contrato: tests/unit/titulos-de-push.test.ts.
 */

/** Título para a equipe do estabelecimento, pelo que mudou no agendamento. */
export const TITULO_DO_PUSH_DA_EQUIPE = {
  created: "Novo agendamento",
  cancelled: "Agendamento cancelado",
  rescheduled: "Agendamento remarcado",
  service: "Serviço do horário alterado",
  transferred: "Horário passou para outro profissional",
  series: "Novos agendamentos em série",
  arrived: "Cliente chegou",
} as const;

/** Título para a gestão quando um profissional bloqueia a própria agenda. */
export const TITULO_DO_PUSH_BLOQUEIO_DA_EQUIPE = "Bloqueio na agenda da equipe";
export const TITULO_DO_PUSH_AUSENCIA = "Ausência na equipe";
export const TITULO_DO_PUSH_PEDIDO_DE_FOLGA = "Pedido de folga";

/**
 * Títulos de push por tipo de evento. Sem PII.
 *
 * AS CHAVES SÃO O ENUM `domain_event_type` DO BANCO, em maiúsculas com
 * underscore. Estavam em minúsculas com ponto (`appointment.created`) e o
 * banco grava `APPOINTMENT_CREATED` — nenhuma chave casava. Medido na fila:
 *
 *   APPOINTMENT_CREATED        348
 *   APPOINTMENT_STATUS_CHANGED 126
 *   APPOINTMENT_UPDATED         81
 *   WHATSAPP_BOOKING_CREATED    15
 *
 * Consequência: TODO push caía no genérico "Atualização no seu agendamento", e
 * o canal de WhatsApp saía sempre por `whatsapp_skipped_no_template` — ou seja,
 * nunca enviava nada. `APPOINTMENT_STATUS_CHANGED`, que é o evento de
 * cancelamento, não tinha entrada em lugar nenhum.
 */
export const TITULO_DO_PUSH_DO_CLIENTE: Record<string, string> = {
  APPOINTMENT_CREATED: "Agendamento confirmado",
  // a série da tela "Repetir" (migração 20261124002470): UM push para todas as
  // repetições, pelo atendimento de origem (o gatilho não grava push por repetição)
  APPOINTMENT_SERIES_CREATED: "Seus horários foram confirmados",
  APPOINTMENT_CANCELLED: "Agendamento cancelado",
  APPOINTMENT_RESCHEDULED: "Agendamento remarcado",
  APPOINTMENT_UPDATED: "Agendamento atualizado",
  APPOINTMENT_STATUS_CHANGED: "Agendamento atualizado",
  WHATSAPP_BOOKING_CREATED: "Agendamento confirmado",
  PAYMENT_CONFIRMED: "Pagamento confirmado",
  PAYMENT_FAILED: "Pagamento não aprovado",
};

/** Evento sem título próprio. */
export const TITULO_DO_PUSH_PADRAO = "Atualização no seu agendamento";

/** "Ana, Corte, 10/12 às 14:30" (partes que faltam são puladas). */
export function corpoDoPush(partes: Array<string | null | undefined>): string {
  return partes
    .map((parte) => parte?.trim())
    .filter(Boolean)
    .join(", ");
}
