/**
 * O id da mensagem que "Tentar novamente" cria: sempre o mesmo para a mesma mensagem que
 * falhou (o id dela mais um). Dois toques pedem o mesmo id, e enqueue_whatsapp_reply não
 * enfileira duas vezes. Se o reenvio também falhar, o próximo parte do id dele.
 */
export function idDoReenvio(id: string): string {
  const fim = (Number.parseInt(id.slice(-12), 16) + 1) % 2 ** 48;
  return id.slice(0, -12) + fim.toString(16).padStart(12, "0");
}
