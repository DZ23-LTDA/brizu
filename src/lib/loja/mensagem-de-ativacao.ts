/**
 * Texto da página /ativar/$token para cada código de erro do convite do
 * pré-cadastro: a abertura (inspectPreRegistrationToken e a RPC
 * brizu_abrir_convite_pre_cadastro, migração 20261124002050), o limite da API
 * pública e a reivindicação (redeem_pre_registration_claim, 001360).
 * `tentarDeNovo` marca as falhas passageiras, em que vale tentar de novo.
 */
import { AVISO_CONTA_SEM_EMAIL, RECUSA_SEM_EMAIL } from "@/lib/conta/email-verdadeiro";

export type MensagemDeAtivacao = {
  texto: string;
  tentarDeNovo: boolean;
  /** ação além de tentar de novo: abrir a conta (negócio já reivindicado) */
  irParaMinhaConta?: boolean;
};

const MENSAGENS: Record<string, MensagemDeAtivacao> = {
  invite_not_found: {
    texto: "Não encontramos este convite. Confira se o link foi copiado inteiro.",
    tentarDeNovo: false,
  },
  invite_inactive: {
    texto:
      "Este convite já foi usado, revogado ou substituído por um mais novo. Use o link mais recente que você recebeu.",
    tentarDeNovo: false,
  },
  invite_expired: {
    texto: "Este convite expirou. Solicite uma nova validação à equipe do Brizu.",
    tentarDeNovo: false,
  },
  pre_registration_not_found: {
    texto: "O cadastro deste convite não existe mais. Fale com a equipe do Brizu.",
    tentarDeNovo: false,
  },
  pre_registration_ineligible: {
    texto: "Este negócio não está disponível para reivindicação. Fale com a equipe do Brizu.",
    tentarDeNovo: false,
  },
  already_claimed: {
    texto: "Este negócio já foi reivindicado. Se foi você, entre com a conta que reivindicou.",
    tentarDeNovo: false,
    irParaMinhaConta: true,
  },
  ownership_verification_required: {
    texto:
      "Recebemos sua solicitação. A propriedade precisa ser confirmada antes de criar a conta do negócio.",
    tentarDeNovo: false,
  },
  ramo_required: {
    texto:
      "Falta marcar o ramo do seu negócio. O convite continua valendo: marque e tente de novo.",
    tentarDeNovo: true,
  },
  slug_conflict: {
    texto:
      "Já existe um negócio com este endereço no Brizu. A equipe precisa revisar antes de concluir.",
    tentarDeNovo: false,
  },
  forbidden_identity: {
    // sessão vencida no meio: tentar de novo revalida o convite e relê a sessão,
    // e o botão da página leva ao login
    texto:
      "Não foi possível confirmar sua conta para este convite. Tente de novo e entre outra vez.",
    tentarDeNovo: true,
  },
  [RECUSA_SEM_EMAIL]: {
    texto: `${AVISO_CONTA_SEM_EMAIL} Saia desta conta e abra o link do convite de novo: ele continua valendo.`,
    tentarDeNovo: false,
  },
  invalid_vertical: {
    texto: "Este convite não é deste tipo de negócio. Fale com a equipe do Brizu.",
    tentarDeNovo: false,
  },
  invite_open_failed: {
    texto: "Não conseguimos abrir o convite agora. Tente de novo em alguns instantes.",
    tentarDeNovo: true,
  },
  invite_lookup_failed: {
    texto: "Não conseguimos consultar o convite agora. Tente de novo em alguns instantes.",
    tentarDeNovo: true,
  },
  pre_registration_lookup_failed: {
    texto: "Não conseguimos carregar os dados do convite agora. Tente de novo em alguns instantes.",
    tentarDeNovo: true,
  },
  rate_limit_exceeded: {
    // sem botão imediato: cada clique conta no limite e prolonga a espera; o
    // usuário recarrega a página depois de alguns minutos
    texto: "Muitas tentativas seguidas. Aguarde alguns minutos e abra o link de novo.",
    tentarDeNovo: false,
  },
};

const PADRAO: MensagemDeAtivacao = {
  texto: "Este convite não está disponível agora. Tente de novo ou fale com a equipe do Brizu.",
  tentarDeNovo: true,
};

export function mensagemDeAtivacao(codigo: string | null | undefined): MensagemDeAtivacao {
  // o transporte da server function pode embrulhar a mensagem ("Error: x")
  const c = (codigo ?? "").replace(/^(?:[A-Za-z]*Error:\s*)+/, "").trim();
  if (c && Object.prototype.hasOwnProperty.call(MENSAGENS, c)) return MENSAGENS[c]!;
  return PADRAO;
}

/** Códigos que a página sabe traduzir (o teste confere que cobrem os do servidor e do banco). */
export const CODIGOS_DE_ATIVACAO = Object.keys(MENSAGENS);
