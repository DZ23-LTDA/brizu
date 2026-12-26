/**
 * "Cartão e faturas" de Minha Assinatura: o que a dona vê em cada situação da cobrança do plano.
 * A situação vem do servidor (cartao-e-faturas.server.ts); aqui só há texto e regra de exibição.
 */
export type CobrancaDaLoja =
  /** quem pediu não é a dona principal da loja */
  | { situacao: "nao_e_dona" }
  /** a assinatura que cobra a loja foi contratada por outra conta (ex.: a dona anterior) */
  | {
      situacao: "de_outra_pessoa";
      /** já não renova: vale até o fim do período que a dona anterior pagou */
      acaba: boolean;
    }
  /** não há cliente no provedor: teste grátis, Pix ou plano liberado pela equipe */
  | { situacao: "sem_cadastro"; origem: string | null }
  /** misturado: o cadastro no provedor também tem dados de outra pessoa, e não abre para nenhuma das duas */
  | {
      situacao: "com_cadastro" | "cadastro_misturado";
      assinatura: string;
      cancelaNoFim: boolean;
    };

export type RenovacaoNoCartao =
  | "renova"
  | "termina"
  | "atrasada"
  | "pausada"
  | "de_outra_pessoa"
  | "paga_pela_anterior"
  | "nao";

/**
 * O que esperar da próxima cobrança no cartão. `nao`: nenhuma assinatura em vigor (sem cadastro,
 * cancelada ou com o primeiro pagamento não feito). Só `renova` promete renovação.
 */
export function renovacaoNoCartao(cobranca: CobrancaDaLoja | undefined): RenovacaoNoCartao {
  if (cobranca?.situacao === "de_outra_pessoa") {
    return cobranca.acaba ? "paga_pela_anterior" : "de_outra_pessoa";
  }
  if (cobranca?.situacao !== "com_cadastro" && cobranca?.situacao !== "cadastro_misturado") {
    return "nao";
  }
  switch (cobranca.assinatura) {
    case "active":
    case "trialing":
      return cobranca.cancelaNoFim ? "termina" : "renova";
    case "past_due":
    case "unpaid":
      return "atrasada";
    case "paused":
      return "pausada";
    default:
      return "nao";
  }
}

type Conteudo = { texto: string; abre: boolean };

function comCadastro(assinatura: string, cancelaNoFim: boolean): string {
  switch (assinatura) {
    case "active":
    case "trialing":
      return cancelaNoFim
        ? "O cancelamento está marcado e a assinatura não será renovada. Você ainda pode ver as faturas e a forma de pagamento."
        : "Troque o cartão, baixe as faturas ou cancele a assinatura.";
    case "unpaid":
      return "O plano está pausado porque o último pagamento não está confirmado. Veja as faturas e a forma de pagamento. Se elas estiverem em dia, fale com a equipe do Brizu.";
    case "past_due":
      return "O último pagamento não foi aprovado. Atualize o cartão ou pague a fatura em aberto para regularizar o plano.";
    case "paused":
      return "A assinatura no cartão está pausada. Veja as faturas e a forma de pagamento.";
    case "canceled":
      return "A assinatura no cartão foi cancelada. As faturas antigas continuam disponíveis.";
    case "incomplete":
    case "incomplete_expired":
      return "O primeiro pagamento não foi concluído. Veja a fatura e a forma de pagamento.";
    default:
      return "Veja as faturas e a forma de pagamento da assinatura.";
  }
}

/** `acesso` é o estado que o banco aplica (dz23_plan_state): FULL, TRIAL, GRACE ou RESTRICTED. */
export function conteudoDeCartaoEFaturas(
  cobranca: CobrancaDaLoja,
  acesso: string | null,
): Conteudo {
  switch (cobranca.situacao) {
    case "com_cadastro":
      return { texto: comCadastro(cobranca.assinatura, cobranca.cancelaNoFim), abre: true };
    case "cadastro_misturado":
      return {
        texto:
          "O cadastro do cartão desta empresa ficou junto com o de outra pessoa que já contratou o plano. Para proteger as duas, ele não abre por aqui. Fale com o suporte do Brizu para trocar o cartão, receber suas faturas ou cancelar.",
        abre: false,
      };
    case "nao_e_dona":
      return { texto: "Só a dona da empresa pode ver o cartão e as faturas.", abre: false };
    case "de_outra_pessoa":
      if (cobranca.acaba) {
        return {
          texto:
            "Este plano foi pago pela dona anterior até o vencimento e não será renovado. Para não perder o acesso, assine no seu nome. No mesmo plano, a primeira cobrança fica para o fim do período já pago; em outro plano, ela é feita na hora.",
          abre: false,
        };
      }
      return {
        texto:
          "A assinatura foi contratada por outra pessoa, e só ela vê o cartão e as faturas. Para passar a cobrança para o seu nome, fale com o suporte do Brizu.",
        abre: false,
      };
    case "sem_cadastro":
      if (acesso === "TRIAL") {
        return {
          texto:
            "Você está no teste grátis: não há cartão cadastrado e nada será cobrado. As faturas aparecem aqui depois que você contratar um plano no cartão.",
          abre: false,
        };
      }
      if (acesso === "GRACE" || acesso === "RESTRICTED") {
        return {
          texto:
            "Não há cartão cadastrado e o plano não está em dia. Escolha um plano nesta tela para regularizar.",
          abre: false,
        };
      }
      if (acesso === "FULL" && cobranca.origem === "woovi") {
        return {
          texto:
            "Seu plano é pago por Pix, então não há cartão cadastrado. As cobranças ficam no Histórico Recente.",
          abre: false,
        };
      }
      if (acesso === "FULL" && cobranca.origem === "manual") {
        return {
          texto:
            "Seu plano foi liberado pela equipe do Brizu, sem cobrança no cartão. Por isso não há cartão nem faturas aqui.",
          abre: false,
        };
      }
      return { texto: "Não há cartão cadastrado nesta empresa.", abre: false };
  }
}
