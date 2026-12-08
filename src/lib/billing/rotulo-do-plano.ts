import { TIERS, nomeComercial, type PlanTier } from "@/lib/billing/catalog";

/**
 * Rótulo do selo de plano no cabeçalho do painel. Só exibe: quem decide o
 * acesso é o banco (dz23_plan_state e a RLS).
 *
 * A loja em teste grátis tem `plan = 'free'` e `trial_ends_at` no futuro; antes
 * o cabeçalho mostrava o valor cru ("free"), que a dona lia como "plano
 * gratuito" logo depois de criar a loja com todos os recursos liberados.
 * Plano pago aparece pelo nome comercial do catálogo ("2 a 5 Profissionais"),
 * nunca pelo código técnico.
 */
function ehTierPago(plano: string): plano is PlanTier {
  return (TIERS as readonly string[]).includes(plano);
}

export function rotuloDoPlano(
  loja: { plan?: string | null; trial_ends_at?: string | null },
  agora: Date = new Date(),
): string | null {
  const plano = loja.plan?.trim().toLowerCase() || null;
  if (plano && ehTierPago(plano)) return nomeComercial(plano);
  const fim = loja.trial_ends_at ? Date.parse(loja.trial_ends_at) : Number.NaN;
  if (Number.isFinite(fim) && fim > agora.getTime()) return "Teste grátis";
  // free, nulo ou código desconhecido: nunca mostra o valor técnico cru
  return plano ? "Sem plano" : null;
}
