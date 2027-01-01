/**
 * Tipos de scripts/deploy/conferir-auth.mjs (pré-checagem da confirmação
 * automática do Supabase Auth, roteiro de deploy etapa 0.6).
 */

/**
 * Recebe a resposta de `GET /auth/v1/settings` e devolve a lista de problemas:
 * vazia só quando `mailer_autoconfirm`, `phone_autoconfirm` e `saml_enabled`
 * são `false`.
 */
export function problemasDoAuth(configuracoes: unknown): string[];

/** Recebe o corpo da resposta de um login sem captcha; `null` só com a recusa `captcha_failed`; lança se não provar nada. */
export function problemaDoCaptcha(resposta: unknown): string | null;
