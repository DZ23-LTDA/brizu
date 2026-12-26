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

/** A conta do código do WhatsApp tem um endereço interno (wa_…@dz23.local), que não recebe nada. */
export function temEmailVerdadeiro(
  conta: { email?: string | null; email_confirmed_at?: string | null } | null | undefined,
): boolean {
  const email = conta?.email?.trim() ?? "";
  return email !== "" && !/@dz23\.local$/i.test(email) && Boolean(conta?.email_confirmed_at);
}
