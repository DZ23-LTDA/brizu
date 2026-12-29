/**
 * A volta do Google ou da Apple com erro. O Auth recusa ligar um login novo a uma conta com segundo fator que não foi conferido
 * (20261124003572), e responde com um erro genérico. A frase serve a qualquer falha e não diz se a conta existe.
 */
import { AVISO_RECUPERACAO, recusaPorRecuperacao } from "@/lib/conta/erro-de-autenticacao";
import { conteudoDoToken } from "@/lib/conta/login-recente";

const CHAVE = "brizu-login-externo";
const NOME = { google: "o Google", apple: "a Apple" } as const;
export type LoginExterno = keyof typeof NOME;

/** `conta`: quem está LIGANDO o login à própria conta. Sem ela, é só entrar. */
export function saindoParaLoginExterno(provedor: LoginExterno, conta = ""): void {
  try {
    window.sessionStorage.setItem(CHAVE, `${provedor} ${conta}`);
  } catch {
    // armazenamento bloqueado: a volta com erro usa a frase do Google, a mais comum
  }
}

/** A frase para a tela, ou nulo se a página não é a volta de um login externo que falhou. */
export function recusaDoLoginExterno(endereco: { search: string; hash: string }): string | null {
  const daBusca = new URLSearchParams(endereco.search);
  const volta = daBusca.has("error")
    ? daBusca
    : new URLSearchParams(endereco.hash.replace(/^#/, ""));
  const erro = volta.get("error");
  if (!erro) return null;
  let nome: string = NOME.google;
  try {
    if (window.sessionStorage.getItem(CHAVE)?.startsWith("apple")) nome = NOME.apple;
    window.sessionStorage.removeItem(CHAVE);
  } catch {
    // idem
  }
  if (erro === "access_denied") return null;
  if (recusaPorRecuperacao(volta.get("error_description"))) return AVISO_RECUPERACAO;
  return `Não foi possível entrar. Se a sua conta tem segundo fator, entre com o e-mail e a senha dela e ligue ${nome} em Segundo fator. Só serve o login com o mesmo e-mail da conta.`;
}

/**
 * Quem foi ligar o Google ou a Apple e escolheu um login de outro e-mail volta dentro de OUTRA conta. A frase para a tela, ou nulo.
 * A marca pode ter sobrado de uma desistência: só conta a sessão que nasceu de um login externo.
 */
export function entrouEmOutraConta(sessao: {
  access_token: string;
  user?: { id: string };
}): string | null {
  let conta: string | undefined;
  try {
    conta = window.sessionStorage.getItem(CHAVE)?.split(" ")[1];
  } catch {
    return null;
  }
  const { amr } = conteudoDoToken(sessao.access_token);
  const externo = Array.isArray(amr) && amr.some((a) => a?.method === "oauth");
  if (!conta || !externo || sessao.user?.id === conta) return null;
  return "O login que você escolheu tem outro e-mail e não foi ligado. A sua conta continua como estava: entre com o e-mail e a senha dela.";
}
