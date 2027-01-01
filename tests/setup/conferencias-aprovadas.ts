/*
 * A lista fechada do que conta como conferência numa porta do servidor. Cada linha diz o que sustenta a
 * conferência; tests/unit/portas-do-servidor.test.ts cobra que a função chegue mesmo até lá e que a função do
 * banco exista. Nome parecido em outro arquivo não vale, e conferência fora da lista reprova.
 */

export const CONFERENCIAS = ["sessao", "loja", "papel", "segredo", "limite"] as const;
export type Conferencia = (typeof CONFERENCIAS)[number];

type Aprovada = {
  confere: Conferencia;
  /** funções do banco que respondem */
  banco?: string[];
  /** tabelas do banco lidas para responder */
  tabela?: string[];
  /** quem responde quando não é o banco do Brizu */
  codigo?: string;
};

const API = "src/lib/conta/auth-api.server.ts";
const ASSINATURA = "src/lib/seguranca/assinatura.server.ts";

/** arquivo onde está escrita # nome */
export const FUNCOES_QUE_CONFEREM: Record<string, Aprovada> = {
  [`${API}#requireApiAuth`]: { confere: "sessao", codigo: "getClaims" },
  [`${API}#assertShopMember`]: { confere: "loja", banco: ["is_shop_member"] },
  [`${API}#assertShopOwner`]: { confere: "loja", banco: ["is_shop_primary_owner"] },
  [`${API}#assertDonaDaLoja`]: { confere: "loja", banco: ["brizu_dona_da_loja"] },
  [`${API}#assertPodeConectarGoogleDoProfissional`]: { confere: "loja", banco: ["is_shop_owner"] },
  [`${API}#assertPlatformAdmin`]: { confere: "papel", tabela: ["user_roles"] },
  "src/lib/plataforma/platform-auth.server.ts#assertSuperAdmin": {
    confere: "papel",
    banco: ["has_role"],
  },
  "src/lib/loja/dona-da-loja.server.ts#exigirDonaDaLoja": {
    confere: "loja",
    banco: ["brizu_dona_da_loja"],
  },
  "src/lib/loja/configurar-loja.functions.ts#exigirDono": { confere: "loja", tabela: ["shops"] },
  "src/lib/sofia/sofia-barber.functions.ts#assertShopOwner": {
    confere: "loja",
    banco: ["is_shop_owner"],
  },
  "src/lib/google/google-calendar.functions.ts#assertPodeConectarGoogleDoProfissional": {
    confere: "loja",
    banco: ["is_shop_owner"],
  },
  "src/lib/atendimento/whatsapp-conversa-da-loja.ts#exigirEquipeDaLoja": {
    confere: "loja",
    banco: ["is_shop_staff"],
  },
  "src/lib/agenda/quem-mexe-no-atendimento.server.ts#papelNoAtendimento": {
    confere: "loja",
    banco: ["brizu_operador_da_agenda", "brizu_profissional_do_atendimento"],
  },
  "src/lib/financeiro/revenue-protection.functions.ts#alcanceDasFaltas": {
    confere: "loja",
    banco: ["is_shop_staff", "is_shop_member"],
  },
  [`${ASSINATURA}#iguaisEmTempoConstante`]: { confere: "segredo", codigo: "timingSafeEqual" },
  [`${ASSINATURA}#conferirSegredoDoPedido`]: { confere: "segredo", codigo: "timingSafeEqual" },
  [`${ASSINATURA}#conferirAssinaturaStripe`]: { confere: "segredo", codigo: "timingSafeEqual" },
  [`${ASSINATURA}#conferirAssinaturaStandardWebhooks`]: {
    confere: "segredo",
    codigo: "timingSafeEqual",
  },
  "src/lib/infra/rate-limit.server.ts#checkRateLimit": {
    confere: "limite",
    banco: ["rate_limit_check"],
  },
  // por sessão, IP e conta, conforme a origem da sessão (20261124003577)
  "src/lib/conta/segundo-fator.functions.ts#recusaPorTentativas": {
    confere: "limite",
    banco: ["brizu_tentativa_do_fator"],
  },
};

/** Funções do banco que a porta pode chamar ela mesma para saber se a pessoa pode. */
export const BANCO_QUE_CONFERE: Record<string, "loja" | "papel"> = {
  brizu_dona_da_loja: "loja",
  /** quem opera a agenda, ou o profissional só na própria */
  brizu_escopo_do_ator_na_agenda: "loja",
  brizu_gerencia_da_loja: "loja",
  can_manage_inventory: "loja",
  /** o atendimento é de quem pede */
  eh_agendamento_do_usuario: "loja",
  has_role: "papel",
  is_shop_manager: "loja",
  is_shop_member: "loja",
  is_shop_owner: "loja",
  is_shop_primary_owner: "loja",
  is_shop_staff: "loja",
};
