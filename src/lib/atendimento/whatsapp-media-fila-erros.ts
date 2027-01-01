/**
 * Erros da fila de mídia do WhatsApp que recusam o pedido de vez: repetir o
 * mesmo envio não muda nada, então a tela não oferece "tente de novo".
 *
 * Fica fora do módulo de servidor para a tela e os testes importarem sem
 * puxar o cliente de serviço do banco.
 */

export const MIDIA_RECUSADA_PELA_FILA =
  "O sistema recusou este envio e ele não foi enviado. Anexe o arquivo de novo; se o nome for muito longo, renomeie o arquivo antes.";

/** 22023: dado inválido na fila (ex.: nome fora da faixa). 23505: pedido duplicado. */
const CODIGOS_RECUSA_PERMANENTE: ReadonlySet<string> = new Set(["22023", "23505"]);

export function ehRecusaPermanenteDaFila(codigo: string | undefined): boolean {
  return codigo !== undefined && CODIGOS_RECUSA_PERMANENTE.has(codigo);
}
