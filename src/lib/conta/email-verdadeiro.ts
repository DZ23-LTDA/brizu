/**
 * Quem cria ou administra um estabelecimento tem e-mail verdadeiro e confirmado: é por ele que a conta volta para a
 * pessoa quando o número de telefone passa a ser de outra. Quem decide é o banco (migração 20261124003377); aqui
 * ficam as frases e a conferência que evita preencher um formulário que seria recusado.
 */
export const RECUSA_SEM_EMAIL = "CONTA_SEM_EMAIL_CONFIRMADO";
export const AVISO_CONTA_SEM_EMAIL =
  "Para criar ou administrar um estabelecimento, use uma conta com e-mail e senha.";
export const AVISO_ENTRE_COM_EMAIL =
  "Por segurança, quem administra um estabelecimento entra com e-mail e senha.";

/** A mesma frase no cartão, na página e na recusa do banco (20261124003538). */
export const AVISO_FATOR_SEM_EMAIL = "Para usar o segundo fator, confirme antes um e-mail.";

/** A conta do código do WhatsApp tem um endereço interno (wa_…@dz23.local), que não recebe nada. */
export function recebeEmail(email: string | null | undefined): email is string {
  const endereco = email?.trim() ?? "";
  return endereco !== "" && !/@dz23\.local$/i.test(endereco);
}

export function temEmailVerdadeiro(
  conta: { email?: string | null; email_confirmed_at?: string | null } | null | undefined,
): boolean {
  return recebeEmail(conta?.email) && Boolean(conta?.email_confirmed_at);
}

/** Vai só para a caixa do e-mail, nunca para a tela de quem pediu. */
export const AVISO_EMAIL_JA_TEM_CONTA =
  "Alguém pediu para usar este e-mail numa conta que entra pelo WhatsApp, mas ele já tem uma conta. As duas não se juntam: para usar a que já existe, entre com e-mail e senha.";
