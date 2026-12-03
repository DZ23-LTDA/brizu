/** Falha temporária que só pode dar certo depois de um prazo conhecido (ex.:
 * uma reserva que vence em 60 s). A fila conta a tentativa normalmente, mas não
 * tenta de novo antes de `atrasoMinimoMs`: assim as 5 tentativas não se esgotam
 * dentro do prazo e o evento não vai para a lista de falhas antes da hora.
 */
/** Evento que ainda NÃO tem quem o entregue (ex.: campanha de WhatsApp antes
 * do consumidor existir). A fila não pode dar como entregue nem gastar as
 * tentativas: o evento volta a PENDING para daqui a `atrasoMinimoMs`, com o
 * motivo em `last_error` (visível), sem contar tentativa e sem lista de falhas.
 */
export class OutboxEstacionarError extends Error {
  constructor(
    message: string,
    readonly atrasoMinimoMs: number,
  ) {
    super(message);
    this.name = "OutboxEstacionarError";
  }
}

export class OutboxAdiarEntregaError extends Error {
  constructor(
    message: string,
    readonly atrasoMinimoMs: number,
  ) {
    super(message);
    this.name = "OutboxAdiarEntregaError";
  }
}
