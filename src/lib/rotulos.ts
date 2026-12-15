/**
 * Códigos do banco → texto que a pessoa lê.
 *
 * Valor sem tradução aparece como veio: melhor mostrar o código do que esconder a informação.
 */
export function rotulo(mapa: Record<string, string>, valor: string | null | undefined): string {
  if (!valor) return "—";
  // hasOwn: um código como "constructor" não pode trazer propriedade herdada do objeto
  return Object.hasOwn(mapa, valor) ? mapa[valor] : valor;
}

export const TIPO_DE_CUPOM = { percent: "Percentual", fixed: "Valor fixo" };

export const CANAL = { whatsapp: "WhatsApp", email: "E-mail", sms: "SMS" };

export const TIPO_DE_ITEM = { service: "serviço", product: "produto", other: "outro" };

export const LISTA_DE_ESPERA = {
  waiting: "Aguardando",
  offered: "Oferecida",
  accepted: "Aceita",
  declined: "Recusada",
  expired: "Expirada",
  canceled: "Cancelada",
};

export const PACOTE_VENDIDO = {
  active: "Ativo",
  expired: "Vencido",
  depleted: "Esgotado",
  canceled: "Cancelado",
};

export const PLANO = {
  free: "Grátis",
  starter: "Starter",
  growth: "Growth",
  business: "Business",
  enterprise: "Enterprise",
  pro: "Pro",
};

export const SITUACAO_DO_PLANO = {
  active: "Ativo",
  trialing: "Em teste",
  past_due: "Pagamento atrasado",
  canceled: "Cancelado",
};

export const ORIGEM_DO_ACESSO = {
  stripe: "Stripe",
  pix: "Pix",
  cash: "Dinheiro",
  manual: "Manual",
  partner: "Parceiro",
  lifetime: "Vitalício",
  trial: "Teste",
};

export const ACAO_DE_COBRANCA = {
  grant: "Liberar acesso",
  block: "Bloquear",
  change_plan: "Trocar plano",
  trial: "Dar período de teste",
  courtesy: "Cortesia",
  lifetime: "Vitalício",
  renew: "Renovar",
  cancel: "Cancelar",
};

export const SITUACAO_DE_SAUDE = { ok: "Ok", degraded: "Instável", down: "Fora do ar" };

export const SITUACAO_DA_RECOMENDACAO = {
  recommended: "Recomendada",
  dismissed: "Descartada",
  completed: "Concluída",
  expired: "Expirada",
};

export const PRIORIDADE = { low: "Baixa", medium: "Média", high: "Alta", critical: "Crítica" };

export const PRE_CADASTRO = {
  IMPORTED: "Importado",
  READY_FOR_INVITE: "Pronto para convite",
  INVITED: "Convidado",
  LINK_OPENED: "Abriu o link",
  CLAIM_STARTED: "Começou a assumir",
  CLAIMED: "Assumido",
  ONBOARDING: "Configurando",
  ACTIVE: "Ativo",
  PUBLISHED: "Publicado",
  INVALID: "Inválido",
  DUPLICATE: "Duplicado",
  OPTED_OUT: "Pediu para sair",
  EXPIRED: "Expirado",
  SUSPENDED: "Suspenso",
};

export const PRONTIDAO = {
  READY: "Pronto",
  NEEDS_REVIEW: "Revisar",
  INCOMPLETE: "Incompleto",
  INVALID: "Inválido",
};

export const IDENTIDADE = {
  UNIQUE: "Único",
  EXACT_DUPLICATE: "Duplicado",
  PROBABLE_DUPLICATE: "Provável duplicado",
  NEEDS_REVIEW: "Revisar",
};

export const CATALOGO = {
  NOT_REVIEWED: "Não revisado",
  READY_FOR_CATALOG: "Pronto para o catálogo",
  NEEDS_REVIEW: "Revisar",
  DUPLICATE: "Duplicado",
  INVALID: "Inválido",
};

export const PROCEDENCIA = {
  PENDING_REVIEW: "Procedência a revisar",
  APPROVED: "Procedência aprovada",
  REJECTED: "Procedência recusada",
};

export const ACAO_DA_SOFIA = {
  recommend_return_contact: "Chamar para voltar",
  recommend_manual_followup: "Acompanhar manualmente",
  recommend_loyalty_invite: "Convidar para a fidelidade",
  recommend_vip_attention: "Atenção a cliente VIP",
  recommend_feedback_request: "Pedir avaliação",
  recommend_membership_review: "Rever o clube de assinatura",
  recommend_no_action: "Nenhuma ação",
};

export const RISCO = { low: "Baixo", medium: "Médio", high: "Alto", critical: "Crítico" };

export const MOMENTO = {
  now: "Agora",
  after_booking: "Depois de agendar",
  post_service: "Depois do atendimento",
  later: "Mais tarde",
  never: "Nunca",
};
