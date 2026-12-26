/**
 * Entrada, cadastro e recuperação dizem a mesma coisa para quem tem e para quem não tem conta com o e-mail.
 *
 * O Auth só devolve estes erros ANTES de procurar a conta, então mostrá-los não conta nada sobre ela. Qualquer outro
 * (intervalo entre dois e-mails, conta que já existe, falha do envio) pode depender da conta: a tela dá a frase de sempre.
 * A lista é do que pode aparecer, e não do que se esconde: um código novo do Auth nasce calado. Como o envio pode ter
 * falhado sem a tela poder dizer, as frases não prometem o e-mail e dizem o que fazer se ele não vier.
 */
const ANTES_DE_OLHAR_A_CONTA = new Set([
  "captcha_failed",
  "over_request_rate_limit",
  "validation_failed",
  "bad_json",
  "email_address_invalid",
  "email_provider_disabled",
  "request_timeout",
  "weak_password",
]);

/** O erro pode ir para a tela sem dizer se a conta existe? Vale para o envio de link e para o cadastro. */
export function erroNaoDependeDaConta(erro: { code?: string; name?: string }): boolean {
  // sem resposta do Auth (rede, porta de entrada fora): igual para todo mundo
  if (erro.name === "AuthRetryableFetchError" || erro.name === "AuthUnknownError") return true;
  return erro.code !== undefined && ANTES_DE_OLHAR_A_CONTA.has(erro.code);
}

/** A conta suspensa é recusada antes de o Auth conferir a senha: para a tela, é a mesma recusa da senha errada. */
export function entradaRecusada(code: string | undefined): boolean {
  return code === "invalid_credentials" || code === "user_banned";
}

const SE_NAO_CHEGAR =
  "Não chegou em alguns minutos? Olhe o spam, peça de novo ou fale com o suporte.";
export const AVISO_DO_CADASTRO = `Confira seu e-mail: se ele ainda não tinha conta, a confirmação vai para lá. Se já tinha, entre com a sua senha ou peça uma nova. ${SE_NAO_CHEGAR}`;
export const AVISO_DA_SENHA_NOVA = `Se houver uma conta com este e-mail, o link para criar a senha nova vai para lá. ${SE_NAO_CHEGAR}`;
export const AVISO_DO_LINK_DE_ACESSO = `O link de acesso vai para este e-mail. ${SE_NAO_CHEGAR}`;
