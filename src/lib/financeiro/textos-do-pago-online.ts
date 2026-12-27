import { formatarReais } from "@/lib/financeiro/pagamento-agendamento";

/** O que a comanda diz do valor já pago online, num lugar só. */
export const TEXTOS_DO_ONLINE = {
  naoConferido:
    "Não foi possível conferir se já há pagamento online. Tente de novo antes de fechar a comanda.",
  mudou: "O pagamento online deste atendimento mudou. Confira o novo valor e feche de novo.",
  contestado:
    "Há um pagamento online contestado neste atendimento. Ele continua descontado: o valor segue com o estabelecimento durante a análise do banco.",
  perdida:
    "O banco devolveu ao cliente um pagamento online deste atendimento. Só é descontado aqui o que ainda está com o estabelecimento.",
  descontaAoFechar: (centavos: number) =>
    `${formatarReais(centavos)} já pagos online serão descontados ao fechar.`,
  sobra: (centavos: number) =>
    `Foram pagos ${formatarReais(centavos)} online a mais do que o total. A devolução é feita pela Agenda, por quem é responsável pelo estabelecimento.`,
  comandaContinuaAberta:
    "Este atendimento tem uma comanda aberta com outros itens, e ela continua aberta. Confira em Comandas.",
};
