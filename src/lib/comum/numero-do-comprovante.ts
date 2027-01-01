/**
 * O número do comprovante, a partir do identificador do pagamento: os 8 primeiros caracteres, sem hífen e em
 * maiúsculas. É a MESMA regra que o banco aplica em private.brizu_comprovantes_do_atendimento (o cliente
 * recebe o número pronto; o painel da loja o calcula aqui). Os dois lados têm teste com o mesmo id fixo:
 * mudar a regra num lado sem o outro reprova.
 */
export function numeroDoComprovante(pagamentoId: string): string {
  return pagamentoId.replace(/-/g, "").slice(0, 8).toUpperCase();
}
