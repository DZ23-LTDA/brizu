/** Resultado da revalidação: só "ok" libera área protegida (fail-closed). */
export type ResultadoDaSessao = "ok" | "recusada" | "sem-conexao";

/** Mensagem do servidor (auth-middleware) quando o token não vale; o navegador a reconhece. */
export const TOKEN_RECUSADO = "Unauthorized: Invalid token";

/** A sessão existe, mas a conta tem segundo fator e ele ainda não foi conferido nela. */
export const FALTA_SEGUNDO_FATOR = "Unauthorized: Second factor required";

const CODIGOS_DE_SESSAO_INVALIDA = new Set([
  "session_not_found",
  "session_expired",
  "bad_jwt",
  "refresh_token_not_found",
  "refresh_token_already_used",
  "user_not_found",
  "user_banned",
]);

/**
 * O Auth disse, com nome ou código, que a sessão acabou. Status sem código conhecido (um
 * 403 de proxy, 429, 5xx) não prova nada: aqui a resposta apaga a sessão do aparelho.
 */
export function sessaoAcabouNoAuth(erro: { name?: string; code?: string } | null): boolean {
  if (!erro) return false;
  return (
    erro.name === "AuthSessionMissingError" ||
    (erro.code !== undefined && CODIGOS_DE_SESSAO_INVALIDA.has(erro.code))
  );
}

/**
 * Erro do `getUser()` → resultado. "recusada" só quando o servidor diz que a sessão
 * é inválida (401/403, sem sessão ou código de sessão inválida); falha de rede,
 * timeout e 5xx são "sem-conexao" e não deslogam ninguém.
 */
export function resultadoDoErroDeSessao(
  erro: { name?: string; status?: number; code?: string } | null | undefined,
): ResultadoDaSessao {
  if (!erro) return "ok";
  if (erro.name === "AuthSessionMissingError") return "recusada";
  if (erro.status === 401 || erro.status === 403) return "recusada";
  if (erro.code && CODIGOS_DE_SESSAO_INVALIDA.has(erro.code)) return "recusada";
  return "sem-conexao";
}

/** Quanto esperar o servidor confirmar a sessão antes de tratar como falha de rede. */
export const PRAZO_DA_CONFIRMACAO_MS = 8000;

/**
 * Confirma a sessão no servidor com prazo finito: sem resposta, ou chamada que lança,
 * é "sem-conexao". Só usuário confirmado é "ok".
 */
export async function confirmarSessaoComPrazo(
  getUser: (expirou: () => boolean) => Promise<{ data: { user: unknown } | null; error: unknown }>,
  prazoMs: number = PRAZO_DA_CONFIRMACAO_MS,
): Promise<ResultadoDaSessao> {
  let relogio: ReturnType<typeof setTimeout> | undefined;
  let expirado = false;
  try {
    const resposta = await Promise.race([
      getUser(() => expirado),
      new Promise<never>((_, rejeitar) => {
        relogio = setTimeout(() => {
          expirado = true;
          rejeitar(new Error("prazo"));
        }, prazoMs);
      }),
    ]);
    if (!resposta.error) return resposta.data?.user ? "ok" : "recusada";
    return resultadoDoErroDeSessao(
      resposta.error as { name?: string; status?: number; code?: string },
    );
  } catch {
    return "sem-conexao";
  } finally {
    clearTimeout(relogio);
  }
}
