/**
 * DZ23 — SINGLE SOURCE OF TRUTH do período de teste.
 *
 * TRIAL_DAYS é a regra de negócio canônica consumida por landing, pricing,
 * signup, onboarding, e-mails, UI e testes — Barber e Beleza usam o MESMO valor.
 * DEVE permanecer igual ao default de `shops.trial_ends_at` no banco
 * (now() + '14 days'), que é o ponto de aplicação real no cadastro. O teste em
 * trial.test.ts trava divergência futura. Mudança comercial de valor exige
 * atualizar ESTE arquivo E o default do banco juntos.
 */
export const TRIAL_DAYS = 14;

/** Rótulo pronto para copy: "14 dias". */
export const TRIAL_LABEL = `${TRIAL_DAYS} dias`;

/** Fim do teste a partir de uma data (default: agora). */
export function trialEndsAt(from: Date = new Date()): Date {
  return new Date(from.getTime() + TRIAL_DAYS * 86_400_000);
}
