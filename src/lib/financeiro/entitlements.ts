import { CARENCIA_DIAS } from "@/lib/financeiro/billing/trial";
import { supabase } from "@/integrations/supabase/client";
import { logger } from "@/lib/infra/logger";

/**
 * ENTITLEMENTS — cliente da SSOT que vive no BANCO.
 *
 * Esta camada NÃO decide nada. Ela só lê o que o servidor já resolveu
 * (`dz23_plan_state` + `plan_entitlements`) para que a interface possa mostrar
 * o estado certo — modo de leitura, recurso fora do plano, trial acabando — em
 * vez de deixar o usuário bater num erro cru de RLS.
 *
 * A autoridade é a RLS: mesmo que alguém adultere o que está aqui no navegador,
 * a escrita continua recusada no banco. Testado ao vivo: com o trial vencido,
 * INSERT em clients/appointments/services devolve 42501; SELECT segue 200.
 */

/** Chaves de feature — as mesmas linhas de `public.plan_entitlements`. */
export type FeatureKey =
  | "agenda"
  | "link_agendamento"
  | "lembretes"
  | "whatsapp"
  | "caixa"
  | "clientes"
  | "relatorios_basicos"
  | "sofia"
  | "comissoes"
  | "fidelidade"
  | "pagamento_sinal"
  | "marketing"
  | "cupons"
  | "app_cliente"
  | "estoque"
  | "comandas"
  | "relatorios_avancados"
  | "acessos_granulares"
  | "metas_faturamento"
  | "clube_assinatura"
  | "multi_unidade"
  | "api"
  | "gerente_conta"
  | "pacotes"
  | "automacoes"
  | "google_calendar"
  | "marketplace"
  | "blog"
  | "profissionais_limite";

/** FULL = plano pago em dia · TRIAL = dentro dos 30 dias de teste · GRACE = pagamento
 *  atrasado dentro da tolerância · RESTRICTED = modo de leitura. */
type EntitlementAccess = "FULL" | "TRIAL" | "GRACE" | "RESTRICTED";

interface PlanState {
  vertical: "BARBER" | "BEAUTY";
  tier: string;
  status: string;
  trialEndsAt: string | null;
  inTrial: boolean;
  access: EntitlementAccess;
}

/** 'sem_teste' = criado sem período grátis · 'encurtado' = o teste foi reduzido · null = teste normal. */
type SituacaoDoTeste = "sem_teste" | "encurtado" | null;

export interface Entitlements {
  state: PlanState;
  teste: SituacaoDoTeste;
  /** feature -> incluída no plano vigente */
  features: Record<string, boolean>;
  /** feature -> limite publicado (null = sem limite publicado) */
  limits: Record<string, number | null>;
}

const FALE_COM_A_EQUIPE = "Se acha que houve engano, fale com a equipe do Brizu.";

/** Não diz o motivo: a tela nunca revela que outra pessoa já usou o mesmo documento. */
export const DETALHE_DO_TESTE_ENCURTADO = `Revisamos o período de teste deste estabelecimento. Assine um plano para continuar com tudo liberado; seus dados ficam como estão. ${FALE_COM_A_EQUIPE}`;

/** Mensagem única para cada estado — o produto fala a mesma coisa em todo lugar. */
export function accessMessage(e: Entitlements): { title: string; detail: string } | null {
  switch (e.state.access) {
    case "RESTRICTED":
      if (e.teste === "sem_teste" && e.state.tier === "free")
        return {
          title: "Este estabelecimento começou sem período de teste",
          detail: `O teste grátis vale uma vez por responsável. Para usar agenda, clientes e caixa, escolha um plano. ${FALE_COM_A_EQUIPE}`,
        };
      if (e.state.tier === "free" && e.state.status === "active" && e.state.trialEndsAt)
        return {
          title: "Seu teste terminou",
          detail:
            "Seus dados continuam guardados. Escolha um plano para voltar a criar horários, clientes e vendas.",
        };
      return {
        title: "Sua conta está em modo de leitura",
        detail:
          "A assinatura está inativa. Seus dados continuam guardados. Escolha um plano para voltar a criar horários, clientes e vendas.",
      };
    case "GRACE":
      return {
        title: "Pagamento pendente",
        detail: `Não conseguimos confirmar o último pagamento. Você tem ${CARENCIA_DIAS} dias de carência: a agenda continua no painel, mas o agendamento online está pausado. Regularize para não passar ao perfil Vitrine (modo de leitura).`,
      };
    default:
      return null;
  }
}

/**
 * Lê o estado do plano, a situação do teste grátis e o catálogo do plano vigente,
 * todos com a autoridade no servidor.
 */
export async function fetchEntitlements(shopId: string): Promise<Entitlements | null> {
  const [{ data: stateRows, error: stateErr }, { data: teste, error: testeErr }] =
    await Promise.all([
      supabase.rpc("dz23_plan_state", { _shop_id: shopId }),
      supabase.rpc("brizu_situacao_do_teste_gratis", { _shop_id: shopId }),
    ]);
  if (stateErr) return null;
  if (testeErr)
    logger.warn("[plano] situação do teste grátis indisponível", { codigo: testeErr.code });
  const row = (Array.isArray(stateRows) ? stateRows[0] : stateRows) as
    | {
        vertical: "BARBER" | "BEAUTY";
        tier: string;
        status: string;
        trial_ends_at: string | null;
        in_trial: boolean;
        access: EntitlementAccess;
      }
    | undefined;
  if (!row) return null;

  const state: PlanState = {
    vertical: row.vertical,
    tier: row.tier,
    status: row.status,
    trialEndsAt: row.trial_ends_at,
    inTrial: row.in_trial,
    access: row.access,
  };

  // No trial vale a linha 'trial' do catálogo — é o que a página pública vende.
  const tierForCatalog = state.access === "TRIAL" ? "trial" : state.tier;
  const { data: catalog } = await supabase
    .from("plan_entitlements")
    .select("feature, included, limit_value")
    .eq("vertical", state.vertical)
    .eq("tier", tierForCatalog);

  const features: Record<string, boolean> = {};
  const limits: Record<string, number | null> = {};
  for (const r of (catalog ?? []) as unknown as Array<{
    feature: string;
    included: boolean;
    limit_value: number | null;
  }>) {
    features[r.feature] = r.included;
    limits[r.feature] = r.limit_value;
  }
  return {
    state,
    teste: teste === "sem_teste" || teste === "encurtado" ? teste : null,
    features,
    limits,
  };
}
