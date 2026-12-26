/**
 * Recusa do "não sou robô" pelo servidor do agendamento público
 * (src/routes/api/public/booking.ts): 403 CAPTCHA_REQUIRED ou 503
 * CAPTCHA_UNAVAILABLE. Ela sai ANTES de qualquer reserva (e antes da cota de
 * agendamento), então o e2e pode clicar de novo sem risco de reservar duas vezes.
 * Qualquer outra resposta é o resultado da reserva e não se repete.
 */
export function recusaDoCaptcha(status: number, corpo: unknown): boolean {
  if (status !== 403 && status !== 503) return false;
  const codigo =
    corpo && typeof corpo === "object" ? (corpo as { code?: unknown }).code : undefined;
  return status === 403 ? codigo === "CAPTCHA_REQUIRED" : codigo === "CAPTCHA_UNAVAILABLE";
}
