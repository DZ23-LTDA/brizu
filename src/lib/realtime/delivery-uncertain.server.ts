/** An external effect may exist, but its acknowledgement cannot be trusted.
 * Keep the outbox claim for reconciliation instead of sending it again.
 * Codes are fixed internal labels; never include provider bodies or credentials.
 */
export class OutboxDeliveryUncertainError extends Error {
  constructor(readonly code: string) {
    super("outbox_delivery_uncertain");
    this.name = "OutboxDeliveryUncertainError";
  }
}

/** Falha ANTES de qualquer envio (ex.: não deu para ler os destinatários): pode tentar outro caminho. */
export class NadaSaiuError extends Error {}
