import { formatarReais } from "@/lib/financeiro/pagamento-agendamento";

/**
 * O valor pago online de um atendimento, na hora de cancelar. Cancelar NUNCA devolve o
 * valor sozinho (docs/deploy/cobranca-cliente-final.md, seção 5): reter ou devolver é
 * decisão de quem recebe. Aqui ficam todos os textos, num lugar só, sem prometer devolução.
 */

/** O que a equipe vê: só quem pode estornar recebe o id do pagamento. */
export type PagoDoAtendimento = {
  saldoCentavos: number;
  /** presente só para a dona e a sócia, que são quem a rota de estorno aceita */
  pagamentoId: string | null;
};

export const TEXTOS_DO_PAGO = {
  lendo: "Conferindo se há pagamento online…",
  indisponivel:
    "Não foi possível conferir se há pagamento online. Tente de novo ou confirme com a pessoa responsável pelo estabelecimento antes de cancelar.",
  pergunta: (centavos: number) =>
    `Este atendimento tem ${formatarReais(centavos)} pagos online. O que fazer com esse valor?`,
  soADonaDevolve: (centavos: number) =>
    `Este atendimento tem ${formatarReais(centavos)} pagos online. Cancelar não devolve o valor. Só a pessoa responsável pelo estabelecimento pode devolver. Peça a quem é responsável.`,
  cancelarEDevolver: "Cancelar e devolver",
  cancelarEManter: "Cancelar e manter o valor",
  devolvido: "Atendimento cancelado e valor devolvido pelo mesmo meio de pagamento.",
  devolucaoPedida:
    "Atendimento cancelado. A devolução foi pedida e a confirmação chega em instantes.",
  devolucaoFalhou:
    "Atendimento cancelado, mas a devolução não foi confirmada. Abra o atendimento na Agenda e confira em Estornar.",
  cancelamentoIncerto:
    "Não foi possível confirmar o cancelamento nem a devolução. Confira o atendimento e o pagamento na Agenda.",
  valorMudou:
    "O valor pago online mudou. Nada foi cancelado nem devolvido: confira o pagamento e tente de novo.",
  devolucaoJaPedida:
    "Já houve um pedido de devolução para este cancelamento. Nada foi cancelado agora: na Agenda, abra o atendimento, use Estornar e depois cancele.",
  repasseARefazer:
    "Uma devolução deste atendimento falhou, e o valor ainda está com o Brizu, que vai mandá-lo de volta para a sua conta. Nada foi cancelado nem devolvido: espere o valor voltar para devolver.",
  jaEstavaCancelado:
    "Este atendimento já estava cancelado. Nada foi devolvido agora: confira o pagamento na Agenda.",
  cliente: (centavos: number) =>
    `Você pagou ${formatarReais(centavos)} online. Cancelar não devolve esse valor automaticamente: quem decide é o estabelecimento. Fale com ele antes de cancelar.`,
  clienteIndisponivel:
    "Não foi possível conferir se há pagamento online deste agendamento. Feche e tente de novo.",
  sofia: (centavos: number) =>
    `Pago online: ${formatarReais(centavos)}. Cancelar não devolve o valor.`,
} as const;
