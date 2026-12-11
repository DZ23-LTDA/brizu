/**
 * Tipos de scripts/deploy/conferir-auth.mjs (pré-checagem da confirmação
 * automática do Supabase Auth, roteiro de deploy etapa 0.6).
 */

/**
 * Recebe a resposta de `GET /auth/v1/settings` e devolve a lista de problemas:
 * vazia só quando `mailer_autoconfirm` e `phone_autoconfirm` são `false`.
 */
export function problemasDoAuth(configuracoes: unknown): string[];
