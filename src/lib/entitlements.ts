import { CARENCIA_DIAS } from "@/lib/billing/trial";
import { supabase } from "@/integrations/supabase/client";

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

/** FULL = plano pago em dia · TRIAL = dentro dos 7 dias de teste · GRACE = pagamento
 *  atrasado dentro da tolerância · RESTRICTED = modo de leitura. */
export type EntitlementAccess = "FULL" | "TRIAL" | "GRACE" | "RESTRICTED";

export interface PlanState {
  vertical: "BARBER" | "BEAUTY";
  tier: string;
  status: string;
  trialEndsAt: string | null;
  inTrial: boolean;
  access: EntitlementAccess;
}

export interface Entitlements {
  state: PlanState;
  /** feature -> incluída no plano vigente */
  features: Record<string, boolean>;
  /** feature -> limite publicado (null = sem limite publicado) */
  limits: Record<string, number | null>;
}

/** Escrita permitida? É o mesmo teste que a RLS faz (`dz23_can_write`). */
export function canWrite(e: Entitlements | null): boolean {
  if (!e) return true; // sem resposta ainda: não bloqueia a UI, o banco decide
  return e.state.access !== "RESTRICTED";
}

/**
 * NÃO É PORTÃO DE FEATURE. O modelo comercial do DZ23 diferencia planos por
 * CAPACIDADE de profissionais (é o que os produtos no Stripe dizem), não por
 * recurso: todo plano pago dá acesso às funcionalidades. O catálogo em
 * `plan_entitlements` reflete isso — hoje devolve `true` para toda feature em
 * todo plano pago. Esta função existe para a UI poder reagir a um estado de
 * acesso (trial vencido, assinatura cancelada), NUNCA para esconder recurso
 * vendido. Não usar para reintroduzir escada de planos.
 */
export function hasFeature(e: Entitlements | null, feature: FeatureKey): boolean {
  if (!e) return true;
  if (e.state.access === "RESTRICTED") return false;
  return e.features[feature] === true;
}

export function featureLimit(e: Entitlements | null, feature: FeatureKey): number | null {
  return e?.limits[feature] ?? null;
}

/** Mensagem única para cada estado — o produto fala a mesma coisa em todo lugar. */
export function accessMessage(e: Entitlements): { title: string; detail: string } | null {
  switch (e.state.access) {
    case "RESTRICTED":
      return {
        title: "Sua conta está em modo de leitura",
        detail:
          "O período de teste terminou (ou a assinatura está inativa). Seus dados continuam aqui e podem ser consultados e exportados — para voltar a lançar agendamentos, clientes e caixa, escolha um plano.",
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
 * Lê o estado do plano e o catálogo do plano vigente. Duas consultas simples,
 * ambas com a autoridade no servidor.
 */
export async function fetchEntitlements(shopId: string): Promise<Entitlements | null> {
  const { data: stateRows, error: stateErr } = await supabase.rpc(
    "dz23_plan_state" as never,
    {
      _shop_id: shopId,
    } as never,
  );
  if (stateErr) return null;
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
    .from("plan_entitlements" as never)
    .select("feature, included, limit_value" as never)
    .eq("vertical" as never, state.vertical as never)
    .eq("tier" as never, tierForCatalog as never);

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
  return { state, features, limits };
}
