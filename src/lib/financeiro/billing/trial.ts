/**
 * DZ23 — SINGLE SOURCE OF TRUTH do período de teste.
 *
 * TRIAL_DAYS é a regra de negócio canônica consumida por landing, pricing,
 * signup, onboarding, e-mails, UI e testes — Barber e Beleza usam o MESMO valor.
 * DEVE permanecer igual ao default de `shops.trial_ends_at` no banco
 * (now() + '7 days', migração 20261124001360) e ao prazo das funções de
 * reivindicação de pré-cadastro. O teste em trial.test.ts trava divergência
 * futura. Mudança comercial de valor exige atualizar ESTE arquivo E o banco.
 *
 * Decisão do dono (2026-11-25): 7 dias, com TODOS os recursos liberados.
 */
export const TRIAL_DAYS = 7;

/** Rótulo pronto para copy: "7 dias". */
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
