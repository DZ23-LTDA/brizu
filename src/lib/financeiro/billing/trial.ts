/**
 * DZ23 — SINGLE SOURCE OF TRUTH do período de teste.
 *
 * TRIAL_DAYS é a regra de negócio canônica consumida por landing, pricing,
 * signup, onboarding, e-mails, UI e testes — Barber e Beleza usam o MESMO valor.
 * DEVE permanecer igual ao default de `shops.trial_ends_at` no banco
 * (now() + '30 days', migração 20261124003619) e ao prazo das funções de
 * reivindicação de pré-cadastro. O teste em prazos-cobranca-banco.test.ts trava
 * divergência futura. Mudança comercial de valor exige atualizar ESTE arquivo E o banco.
 *
 * Decisão da dona (2026-12-30): 30 dias (um ciclo mensal inteiro), com TODOS os
 * recursos liberados, sem cartão.
 */
export const TRIAL_DAYS = 30;

/** Rótulo pronto para copy: "30 dias". */
export const TRIAL_LABEL = `${TRIAL_DAYS} dias`;

/**
 * Carência por atraso de pagamento, em dias (decisão do dono, 2026-11-25). O
 * banco usa o mesmo prazo (private.brizu_plano_acesso, migração 20261124001350).
 */
export const CARENCIA_DIAS = 3;

/** Fim do teste a partir de uma data (default: agora). */
export function trialEndsAt(from: Date = new Date()): Date {
  return new Date(from.getTime() + TRIAL_DAYS * 86_400_000);
}
