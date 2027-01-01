/** O que a equipe lê sobre a cobrança de uma falta. O texto gravado em `stripe_error` nunca vai para a tela. */

/** Motivo conhecido da Stripe (`decline_code` ou `code`). */
export const FRASE_DO_MOTIVO: Record<string, string> = {
  card_declined: "O banco recusou o cartão. O cliente pode falar com o banco ou usar outro cartão.",
  insufficient_funds: "O cartão está sem saldo ou sem limite.",
  expired_card: "O cartão está vencido. Peça outro cartão ao cliente.",
  authentication_required: "O banco pede que o próprio cliente confirme a compra.",
  payment_intent_authentication_failure:
    "O banco não confirmou que era o cliente. Ele pode tentar de novo ou usar outro cartão.",
  incorrect_cvc: "O código de segurança do cartão está errado.",
  incorrect_number: "O número do cartão está errado.",
  processing_error: "O banco não conseguiu processar o cartão agora. Tente de novo mais tarde.",
};
export const STRIPE_FORA_DO_AR = "A Stripe não respondeu agora. Tente de novo em instantes.";
export const STRIPE_RECUSOU_O_PEDIDO = "A Stripe não aceitou o pedido. Avise o suporte.";

const FRASES_DA_STRIPE = new Set([
  ...Object.values(FRASE_DO_MOTIVO),
  STRIPE_FORA_DO_AR,
  STRIPE_RECUSOU_O_PEDIDO,
]);

const NADA_COBRADO = "Nada foi cobrado. Pode tentar cobrar de novo.";
const SEM_CERTEZA = "Não deu para confirmar se cobrou. Confira na Stripe antes de cobrar de novo.";
export const COBRANCA_NAO_CONCLUIDA =
  "Não foi possível concluir esta cobrança. Confira na Stripe antes de tentar de novo. Se continuar, avise o suporte.";

/** Cada marca que o Brizu grava e a frase dela, da mais específica para a mais geral. */
const FRASE_DA_MARCA: [RegExp, string][] = [
  [
    /^conferência falhou em /,
    "A conferência automática falhou e vai tentar de novo. Se continuar, avise o suporte.",
  ],
  [
    /^revisão manual: segunda cobrança |: MAIS DE UMA cobrança confirmada /,
    "Há mais de uma cobrança para esta falta. Devolva na Stripe a que está sobrando.",
  ],
  [
    / confirmado e outra tentativa ainda viva /,
    "Uma cobrança entrou e outra ainda está em andamento. Confira as duas na Stripe.",
  ],
  [/ confirmado com valor /, "O valor cobrado não é o valor da falta. Confira na Stripe."],
  [
    / sem vínculo provado | não é desta falta; /,
    "A cobrança achada na Stripe pode não ser desta falta. Confira na Stripe.",
  ],
  [
    /^revisão manual da receita: /,
    "A cobrança entrou, mas o valor lançado no financeiro não confere. Avise o suporte.",
  ],
  [/^receita a lançar no razão /, "A cobrança entrou. O lançamento no financeiro sai sozinho."],
  [
    / em andamento há mais de 24 h; /,
    "A cobrança está em andamento há mais de um dia. Acompanhe na Stripe.",
  ],
  [
    / ainda em andamento na Stripe /,
    "A cobrança ainda está em andamento. A conferência continua sozinha.",
  ],
  [/^reaberta /, "Uma cobrança apareceu na Stripe depois. A conferência continua sozinha."],
  [/^cobrança iniciada em /, "Cobrança iniciada. Se ficar parada, confira na Stripe."],
  [
    /^resultado incerto, |^status=\S+ conferir na Stripe|^cobrado na Stripe |^cobrança chegou depois /,
    SEM_CERTEZA,
  ],
  [/^status=\S+$/, "A cobrança não foi aprovada."],
  [
    /^pré-verificação do cartão /,
    "A Stripe não respondeu e nada foi cobrado. A conferência libera uma nova tentativa.",
  ],
  [/nada cobrado$/, NADA_COBRADO],
  [/^valor zero$/, "Esta falta não tem valor a cobrar."],
  [/^cliente sem cartão cadastrado/, "O cliente não tem cartão cadastrado."],
  [
    /^o cartão salvo não pertence a este cliente$|^o cadastro do cliente na Stripe não confere$/,
    "O cartão salvo não confere com este cliente. Peça para cadastrar o cartão de novo.",
  ],
  [
    /^o agendamento desta falta não é mais deste cliente/,
    "O agendamento desta falta mudou de cliente ou de estabelecimento. Nada foi cobrado.",
  ],
];

/**
 * A frase da tela, sempre nossa. Marca desconhecida, texto da Stripe ou do banco caem na frase geral. Os códigos das
 * cobranças (`pi_…`) vão junto: sem eles, ninguém acha a cobrança na Stripe.
 */
export function motivoDaCobranca(gravado: string): string {
  const frases = gravado.split(" | ").map((parte) => {
    const marca = FRASE_DA_MARCA.find(([marca]) => marca.test(parte))?.[1];
    if (marca) return marca;
    const daStripe = parte.replace(/^não deu para conferir o cartão: /, "");
    return FRASES_DA_STRIPE.has(daStripe) ? daStripe : COBRANCA_NAO_CONCLUIDA;
  });
  const codigos = [...new Set(gravado.match(/\bpi_[A-Za-z0-9]+/g))].slice(0, 5);
  return [...new Set(frases)]
    .concat(codigos.length ? [`Na Stripe: ${codigos.join(", ")}.`] : [])
    .join(" ");
}
