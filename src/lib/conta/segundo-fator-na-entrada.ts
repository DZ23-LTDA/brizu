/**
 * Sessão que ainda deve o segundo fator (20261124003414): o banco e o servidor a recusam em tudo. Aqui o navegador só leva a
 * pessoa para a tela que pede o código e a traz de volta. Não protege nada sozinho.
 */
import { conteudoDoToken } from "@/lib/conta/login-recente";
import { sanitizeInternalRedirect } from "@/lib/conta/safe-redirect";

export const TELA_DO_SEGUNDO_FATOR = "/auth/segundo-fator";
/** Conferem a entrada elas mesmas, ou só falam com o Auth: sair no meio perderia o link que a pessoa abriu. */
const NAO_INTERROMPER = [
  TELA_DO_SEGUNDO_FATOR,
  "/reset-password",
  "/auth/callback",
  "/auth/senha-nova",
  "/auth/entrar-pelo-link",
];

type ClienteComRpc = {
  rpc: (
    nome: "brizu_segundo_fator_pendente",
  ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};

/** Uma pergunta por sessão e por carga da página. Quem confirma o código recarrega a página. */
const conferidas = new Map<string, Promise<boolean>>();

export function faltaSegundoFator(cliente: ClienteComRpc, accessToken: string): Promise<boolean> {
  const sessao = conteudoDoToken(accessToken).session_id;
  if (typeof sessao !== "string") return Promise.resolve(false);
  let resposta = conferidas.get(sessao);
  if (!resposta) {
    resposta = perguntar(cliente).then((falta) => {
      // sem resposta não se afirma nada: a página segue, o servidor recusa o que tiver de recusar, e a próxima tela pergunta de novo
      if (falta === null) conferidas.delete(sessao);
      return falta === true;
    });
    conferidas.set(sessao, resposta);
  }
  return resposta;
}

/** Nulo quando o banco não respondeu. */
async function perguntar(cliente: ClienteComRpc): Promise<boolean | null> {
  try {
    const { data, error } = await cliente.rpc("brizu_segundo_fator_pendente");
    // com o gancho da API ligado, a recusa vem com o motivo antes de a função rodar
    if (error?.message === "falta_segundo_fator") return true;
    return error ? null : data === true;
  } catch {
    return null;
  }
}

/** Endereço da tela, com a volta para onde a pessoa estava (ou para onde o login ia levá-la). */
export function enderecoDoSegundoFator(aqui: { pathname: string; search: string }): string {
  const volta =
    aqui.pathname === "/login"
      ? new URLSearchParams(aqui.search).get("redirect")
      : aqui.pathname + aqui.search;
  return volta
    ? `${TELA_DO_SEGUNDO_FATOR}?redirect=${encodeURIComponent(volta)}`
    : TELA_DO_SEGUNDO_FATOR;
}

export function irParaSegundoFator(): void {
  if (typeof window === "undefined") return;
  if (NAO_INTERROMPER.some((p) => window.location.pathname.startsWith(p))) return;
  window.location.assign(enderecoDoSegundoFator(window.location));
}

/** Não servem a quem acabou de confirmar o código: a própria tela, e a que diz que a pessoa não tem acesso. */
const NAO_VOLTAR = /^\/(?:auth\/segundo-fator|sem-acesso)(?:[/?#]|$)/;

/** Para onde ir com o código certo. Sem destino, o login escolhe: ele sabe a área de cada papel. */
export function destinoDepoisDoSegundoFator(redirect: string | undefined): string {
  const volta = sanitizeInternalRedirect(redirect);
  return volta && !NAO_VOLTAR.test(volta) ? volta : "/login";
}
