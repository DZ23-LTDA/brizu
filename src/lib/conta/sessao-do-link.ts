/**
 * Qual sessão nasceu do toque no link de recuperação, para a tela da senha nova saber que ele já é a prova. Fica só na memória da página:
 * não vai ao endereço nem ao aparelho. Quem recarrega, ou sai da tela da senha nova, volta à regra do login recente.
 */
import { conteudoDoToken } from "@/lib/conta/login-recente";

let sessao: unknown;

export function guardarSessaoDoLink(accessToken: string | undefined): void {
  sessao = conteudoDoToken(accessToken ?? "").session_id;
}

export const sessaoAbertaPeloLink = () => sessao;
