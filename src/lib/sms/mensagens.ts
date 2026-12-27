/**
 * Frases do SMS do Auth, num lugar só (F23 passo 2). O Send SMS Hook
 * (`hook-sms.server.ts`) devolve estas frases ao Auth, que as repassa ao
 * navegador; a tela "Trocar telefone" (`trocar-telefone.ts`) reconhece as
 * mesmas frases e as mostra como vieram. Sem código de servidor aqui: o
 * navegador também importa este arquivo.
 */
export const MENSAGEM_SMS_INDISPONIVEL =
  "Não conseguimos enviar o SMS agora. Tente mais tarde ou fale com o estabelecimento.";
/** O banco não respondeu, ou a troca deixou de estar liberada: nada foi enviado, e repetir resolve. */
export const MENSAGEM_SMS_TENTE_DE_NOVO = "Não conseguimos enviar o SMS agora. Tente de novo.";
/** O código deste número já saiu: outro apagaria o que a pessoa vai digitar. */
export const MENSAGEM_SMS_JA_PEDIDO =
  "Já mandamos um código para este número. Digite o que chegar por SMS.";
export const MENSAGEM_SMS_MUITAS_TENTATIVAS = "Muitas tentativas; tente de novo mais tarde.";

/** Limite cheio, com o tempo que falta: "Muitas tentativas. Tente de novo em 8 minutos." */
export function mensagemDeEspera(segundos: number): string {
  const minutos = Math.max(1, Math.ceil(segundos / 60));
  const horas = Math.ceil(minutos / 60);
  const [quanto, unidade] = minutos < 60 ? [minutos, "minuto"] : [horas, "hora"];
  return `Muitas tentativas. Tente de novo em ${quanto} ${unidade}${quanto === 1 ? "" : "s"}.`;
}
export const EH_MENSAGEM_DE_ESPERA =
  /^Muitas tentativas\. Tente de novo em \d{1,3} (?:minuto|hora)s?\.$/;
export const MENSAGEM_SMS_FORA_DO_BRASIL = "Use um telefone do Brasil com DDD.";
