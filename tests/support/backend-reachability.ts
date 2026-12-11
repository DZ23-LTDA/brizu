import { isAuthRetryableFetchError, type AuthError } from "@supabase/supabase-js";

/**
 * Classifica a falha de uma operação administrativa do GoTrue.
 *
 * POR QUE ISTO EXISTE
 *
 * O teste de ciclo de vida de usuário depende de um GoTrue acessível. Quando o
 * backend não está alcançável, falhar não diz nada de útil — é ambiente, não
 * regressão. Mas "não está alcançável" e "a credencial está errada" são fatos
 * DIFERENTES, e tratar os dois igual é o modo mais fácil de deixar uma
 * `SERVICE_ROLE_KEY` inválida passar despercebida no CI para sempre.
 *
 * A regra aqui é explícita:
 *
 *  - falha de TRANSPORTE (sem resposta do servidor) → indisponibilidade externa,
 *    o teste registra e para, documentado como
 *    BLOCKED_BY_EXTERNAL_DEPENDENCY=BACKEND_RUNTIME_ACCESS;
 *  - falha de AUTENTICAÇÃO/AUTORIZAÇÃO (400/401/403, credencial inválida,
 *    service role inválida, configuração de auth errada) → o servidor
 *    RESPONDEU e recusou. Isso é defeito de verdade e o teste DEVE falhar.
 *
 * Nenhum `as any`, `@ts-ignore` ou `eslint-disable`: a classificação usa os
 * type guards que o próprio SDK exporta.
 */

export type BackendReachability =
  | { reachable: false; kind: "transport" | "server_error"; reason: string }
  | { kind: "auth_failure"; reachable: true; reason: string }
  | { kind: "other"; reachable: true; reason: string };

/** Mensagens de falha de transporte que não vêm com `status` utilizável. */
const TRANSPORT_MESSAGE =
  /fetch failed|network|timeout|timed out|econnrefused|econnreset|enotfound|socket hang up|connection (refused|reset|closed)/i;

/** Códigos que significam "o GoTrue respondeu e recusou". */
const AUTH_FAILURE_STATUS = new Set([400, 401, 403]);

const AUTH_FAILURE_MESSAGE =
  /invalid (api key|credentials|jwt|token|service.?role)|not authorized|unauthorized|forbidden|signature verification failed/i;

export function classifyAuthError(error: AuthError): BackendReachability {
  /*
   * `isAuthRetryableFetchError` é o guard do próprio SDK para falha de
   * transporte — é a classe usada quando o `fetch` nem chegou a receber
   * resposta. `status` costuma vir 0 nesses casos.
   */
  if (isAuthRetryableFetchError(error)) {
    return { reachable: false, kind: "transport", reason: `transporte: ${error.message}` };
  }

  const status = typeof error.status === "number" ? error.status : null;

  if (status === 0 || (status === null && TRANSPORT_MESSAGE.test(error.message))) {
    return { reachable: false, kind: "transport", reason: `transporte: ${error.message}` };
  }

  /*
   * 5xx é o servidor respondendo que ELE falhou. Não é credencial errada, então
   * não faz o teste falhar; mas também não é falha de transporte, e por isso
   * aparece com classificação própria no relatório.
   */
  if (status !== null && status >= 500) {
    return {
      reachable: false,
      kind: "server_error",
      reason: `servidor ${status}: ${error.message}`,
    };
  }

  if (
    (status !== null && AUTH_FAILURE_STATUS.has(status)) ||
    AUTH_FAILURE_MESSAGE.test(error.message)
  ) {
    return {
      kind: "auth_failure",
      reachable: true,
      reason: `autenticação recusada (${status ?? "sem status"}): ${error.message}`,
    };
  }

  return {
    kind: "other",
    reachable: true,
    reason: `resposta do servidor (${status ?? "sem status"}): ${error.message}`,
  };
}
