import { TIERS, nomeComercial, type PlanTier } from "@/lib/financeiro/billing/catalog";

/**
 * Selo de plano no cabeçalho do painel (PLANO-BRIZU 2.3 e 2.3f). Só exibe: quem
 * decide o acesso é o banco. O selo segue o MESMO estado que a RLS usa
 * (dz23_plan_state, regra em private.brizu_plano_acesso), não as colunas soltas
 * da loja: antes, uma loja com plano pago cancelado ou inadimplente continuava
 * mostrando o nome do plano, e uma cancelada com teste no futuro mostraria
 * "Teste grátis".
 *
 * Textos: os mesmos do aviso de acesso do painel (accessMessage em
 * src/lib/financeiro/entitlements.ts: "Pagamento pendente", "modo de leitura").
 */
export type EstadoDoPlano = {
  /** plano efetivo (lower): free, starter, pro, premium, enterprise */
  tier: string | null;
  /** FULL = pago em dia · TRIAL = teste · GRACE = carência · RESTRICTED = leitura */
  access: "FULL" | "TRIAL" | "GRACE" | "RESTRICTED" | string;
};

export type SeloDoPlano = {
  texto: string;
  /** o selo pede atenção (carência ou modo de leitura) */
  alerta: boolean;
};

function ehTierPago(plano: string): plano is PlanTier {
  return (TIERS as readonly string[]).includes(plano);
}

export function rotuloDoPlano(estado: EstadoDoPlano | null | undefined): SeloDoPlano | null {
  if (!estado) return null;
  const tier = estado.tier?.trim().toLowerCase() ?? "";
  switch (
    String(estado.access ?? "")
      .trim()
      .toUpperCase()
  ) {
    case "FULL":
      // plano pago em dia: o nome comercial; código desconhecido nunca sai cru
      return { texto: ehTierPago(tier) ? nomeComercial(tier) : "Plano ativo", alerta: false };
    case "TRIAL":
      return { texto: "Teste grátis", alerta: false };
    case "GRACE":
      return { texto: "Pagamento pendente", alerta: true };
    case "RESTRICTED":
      return { texto: "Modo de leitura", alerta: true };
    default:
      // estado novo que esta tela não conhece: sem selo (nunca um palpite)
      return null;
  }
}
