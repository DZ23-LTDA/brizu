/**
 * Frases do SMS do Auth, num lugar só (F23 passo 2). O Send SMS Hook
 * (`hook-sms.server.ts`) devolve estas frases ao Auth, que as repassa ao
 * navegador; a tela "Trocar telefone" (`trocar-telefone.ts`) reconhece as
 * mesmas frases e as mostra como vieram. Sem código de servidor aqui: o
 * navegador também importa este arquivo.
 */
export const MENSAGEM_SMS_INDISPONIVEL =
  "Não conseguimos enviar o SMS agora. Tente mais tarde ou fale com a loja.";
export const MENSAGEM_SMS_MUITAS_TENTATIVAS = "Muitas tentativas; tente de novo mais tarde.";
export const MENSAGEM_SMS_FORA_DO_BRASIL = "Use um telefone do Brasil com DDD.";
