/**
 * O Supabase Auth responde em inglês ("Invalid login credentials"), e o leitor de
 * tela lia a frase como veio. A tradução é pelo código do erro, nunca pelo texto.
 */
const MENSAGENS: Record<string, string> = {
  invalid_credentials: "E-mail ou senha incorretos.",
  email_not_confirmed: "Confirme seu e-mail antes de entrar. Veja sua caixa de entrada.",
  user_already_exists: "Já existe uma conta com este e-mail. Entre em vez de cadastrar.",
  email_exists: "Já existe uma conta com este e-mail. Entre em vez de cadastrar.",
  weak_password:
    "Senha fraca ou já vazada em outros sites. Use outra, maior, com letras e números.",
  same_password: "A senha nova precisa ser diferente da atual.",
  current_password_required: "Informe a senha atual para trocar a senha.",
  current_password_invalid: "A senha atual não confere.",
  reauthentication_needed: "Por segurança, entre de novo para trocar a senha.",
  over_request_rate_limit: "Muitas tentativas. Espere um pouco e tente de novo.",
  over_email_send_rate_limit: "Já enviamos um e-mail há pouco. Espere um pouco e tente de novo.",
  signup_disabled: "O cadastro por e-mail está desativado no momento.",
  user_banned: "Esta conta está bloqueada. Fale com o suporte.",
  mfa_verification_failed: "Código inválido.",
  mfa_challenge_expired: "O código expirou. Gere um novo no aplicativo e tente de novo.",
};

/** A frase do código do Supabase Auth, só quando o código é conhecido. */
export function mensagemConhecidaDeAuth(code: string | undefined): string | undefined {
  return code && Object.hasOwn(MENSAGENS, code) ? MENSAGENS[code] : undefined;
}

export function mensagemDeErroDeAuth(erro: { code?: string }): string {
  return (
    (erro.code && Object.hasOwn(MENSAGENS, erro.code) ? MENSAGENS[erro.code] : undefined) ??
    "Não foi possível autenticar agora. Confira os dados e a conexão e tente de novo."
  );
}
