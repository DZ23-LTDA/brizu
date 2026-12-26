/**
 * Catálogo de planos — fonte única de tier, ciclo, código do plano e preço.
 *
 * Preço e `price_id` vêm de `@/data/stripe-catalog` (não se define valor aqui);
 * o nome comercial vem de `@/data/planos`. Todo o resto do sistema (checkout,
 * webhook, Pix, telas) resolve tier, ciclo e valor por estas funções, em vez de
 * traduzir à mão.
 *
 * Dois vocabulários de ciclo existem por motivo real e só se encontram aqui:
 *  - `BillingCycle` ("annual") é o do catálogo da Stripe, compartilhado com o
 *    outro repositório (arquivo byte-idêntico, não se muda);
 *  - `CicloVendido` ("yearly") é o que o Brizu grava e recebe: código do plano
 *    (`pro_yearly`), estado da assinatura, telas e entradas dos checkouts.
 */
import { PLANS as PLANOS_COMERCIAIS } from "@/data/planos";
import {
  PLAN_TIERS,
  priceFor,
  resolverPrecoHistorico,
  type BillingCycle,
  type PlanTier,
} from "@/data/stripe-catalog";

export { PLAN_TIERS, priceFor, type BillingCycle, type PlanTier };

/** Ciclo como o Brizu grava e recebe (telas, código do plano, estado da assinatura). */
export type CicloVendido = "monthly" | "sixMonth" | "yearly";
export const CICLOS_VENDIDOS = ["monthly", "sixMonth", "yearly"] as const;
/** Para `z.enum(...)` nas entradas dos checkouts. */
export const TIERS = ["starter", "pro", "premium", "enterprise"] as const;

/** Planos que não se vendem mais, mas podem estar gravados, e o vendido hoje com o mesmo limite no banco. */
export const PLANOS_ANTIGOS: Record<string, PlanTier> = { growth: "pro", business: "premium" };

/** Plano vendido hoje que corresponde ao gravado; null para gratuito, vazio ou desconhecido. */
export function planoVendido(gravado: string | null | undefined): PlanTier | null {
  const p = (gravado ?? "").toLowerCase();
  if (Object.hasOwn(PLANOS_ANTIGOS, p)) return PLANOS_ANTIGOS[p]!;
  return TIERS.find((t) => t === p) ?? null;
}

export function cicloDoCatalogo(c: CicloVendido): BillingCycle {
  return c === "yearly" ? "annual" : c;
}

export function cicloVendido(c: BillingCycle): CicloVendido {
  return c === "annual" ? "yearly" : c;
}

export function mesesDoCiclo(c: CicloVendido): number {
  return c === "yearly" ? 12 : c === "sixMonth" ? 6 : 1;
}

/** Dias de acesso que um pagamento avulso (Pix) do ciclo compra. */
export const DIAS_DO_CICLO: Record<CicloVendido, number> = {
  monthly: 31,
  sixMonth: 183,
  yearly: 366,
};

/** Valor do período em centavos, sempre lido do catálogo (nunca derivado por desconto). */
export function valorCentavos(tier: PlanTier, ciclo: CicloVendido): number {
  return priceFor(tier, cicloDoCatalogo(ciclo)).amountCents;
}

/** Receita por mês do plano gravado, pelo preço do ciclo; gratuito, vazio ou desconhecido não soma. */
export function mensalidadeCentavos(gravado: string | null, ciclo: string | null): number {
  const tier = planoVendido(gravado);
  const vendido = CICLOS_VENDIDOS.find((c) => c === ciclo) ?? "monthly";
  return tier ? Math.round(valorCentavos(tier, vendido) / mesesDoCiclo(vendido)) : 0;
}

/** Nome comercial do plano ("1 Profissional", "2 a 5 Profissionais"...). */
export function nomeComercial(tier: PlanTier): string {
  return PLANOS_COMERCIAIS.find((p) => p.id === tier)?.name ?? tier;
}

/** Código do plano gravado (`pix_charges.plan_code`, estado da assinatura): `pro_yearly`. */
export function planCode(tier: PlanTier, ciclo: CicloVendido): string {
  return `${tier}_${ciclo}`;
}

/** Lê um código de plano gravado (`pro_yearly`). Estrito: outro formato = erro. */
export function parsePlanCode(code: string): { tier: PlanTier; cycle: CicloVendido } {
  const m = /^(starter|pro|premium|enterprise)_(monthly|sixMonth|yearly)$/.exec(code);
  if (!m) throw new Error("INVALID_PLAN_CODE");
  return { tier: m[1] as PlanTier, cycle: m[2] as CicloVendido };
}

type PriceLike =
  | string
  | {
      id?: string | null;
      lookup_key?: string | null;
      metadata?: Record<string, string> | null;
    }
  | null
  | undefined;

/**
 * Tier e ciclo de um Price da Stripe (objeto ou o identificador gravado): pelo
 * `price_id` do catálogo e, se não estiver nele, por `lookup_key` (ou o id
 * externo antigo) no formato do código do plano. Desconhecido = `null`: quem
 * chama decide o que fazer, nunca cai num plano padrão. `identificador` é o
 * valor que resolveu (é o que se grava no espelho, para o resumo resolver igual).
 */
export function resolveStripePrice(
  price: PriceLike,
): { tier: PlanTier; cycle: CicloVendido; identificador: string } | null {
  if (!price) return null;
  // [valor, aceita o legado "_annual"?] — só o lookup_key (e o identificador já
  // gravado, que veio dele) aceitam o sufixo antigo; price_id e id externo, não
  const candidatos: Array<[string | null | undefined, boolean]> =
    typeof price === "string"
      ? [[price, true]]
      : [
          [price.id, false],
          [price.lookup_key, true],
          [price.metadata?.lovable_external_id, false],
        ];
  for (const [c, aceitaAnnual] of candidatos) {
    if (!c) continue;
    // leitura de assinatura existente: aceita também os IDs antigos (TEC-13)
    const doCatalogo = resolverPrecoHistorico(c);
    if (doCatalogo) {
      return { tier: doCatalogo.tier, cycle: cicloVendido(doCatalogo.cycle), identificador: c };
    }
    try {
      const codigo = aceitaAnnual ? c.replace(/_annual$/, "_yearly") : c;
      return { ...parsePlanCode(codigo), identificador: c };
    } catch {
      /* não é código de plano: tenta o próximo */
    }
  }
  return null;
}
