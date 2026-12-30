/**
 * O único ponto em que a nota fiscal pede a confirmação extra (chave de acesso ou segundo fator, nos últimos 15 minutos)
 * antes de gravar, testar, trocar ou remover a chave do emissor.
 *
 * Quem confere é o banco (public.brizu_confirmacao_recente, 20261124003415; src/lib/conta/confirmacao.ts). A nota ainda não foi
 * ligada a ela, de propósito: até lá a resposta é sempre "indisponivel", e quem chama RECUSA. Para ligar, só este arquivo muda.
 */
type ConfirmacaoExtra = "confirmada" | "entrar_de_novo" | "indisponivel";

export async function confirmacaoExtra(): Promise<ConfirmacaoExtra> {
  return "indisponivel";
}
