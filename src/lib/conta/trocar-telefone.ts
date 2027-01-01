/**
 * Regras da tela "Trocar telefone" (F23 passo 2, fatia 3: R101, R102, R109).
 *
 * O número novo só vale depois do código que o Auth manda por SMS ao número
 * NOVO (`updateUser({ phone })` e depois `verifyOtp` do tipo `phone_change`).
 * Quem leva o número às fichas é o banco, na mesma transação da confirmação
 * (20261124002420). Aqui ficam só a conferência antes de pedir o SMS e a
 * tradução dos erros do Auth para frases que o cliente entende: nunca a
 * mensagem crua do Auth (em inglês) nem o número inteiro.
 */
import { soDigitos, telefoneNacional } from "@/lib/comum/phone";
import {
  EH_MENSAGEM_DE_ESPERA,
  MENSAGEM_SMS_FORA_DO_BRASIL,
  MENSAGEM_SMS_INDISPONIVEL,
  MENSAGEM_SMS_JA_PEDIDO,
  MENSAGEM_SMS_MUITAS_TENTATIVAS,
  MENSAGEM_SMS_TENTE_DE_NOVO,
} from "@/lib/sms/mensagens";

export const MENSAGEM_MESMO_TELEFONE = "Este já é o seu telefone. Digite o número novo.";
export const MENSAGEM_CODIGO_INVALIDO = "Código inválido ou vencido. Confira ou peça um novo.";
export const MENSAGEM_CODIGO_VAZIO = "Digite o código de 6 números que chegou por SMS.";
export const MENSAGEM_NAO_CONFIRMOU = "Não conseguimos confirmar agora. Tente de novo.";
export const MENSAGEM_SEM_REDE = "Sem conexão com a internet. Confira a rede e tente de novo.";
/**
 * O número que o Auth recusa por já ser de outra conta (phone_exists) não é
 * confirmado a quem tenta, na troca e na vinculação: a tela não ensina a
 * enumerar números, mesmo que a resposta de rede do Auth revele o caso
 * (risco aceito, mitigado pelos limites do Auth e do hook de SMS). Frase
 * neutra, com um caminho de ajuda (R031).
 */
export const MENSAGEM_NUMERO_NAO_PODE =
  "Não foi possível usar este número. Confira se digitou certo; se continuar, fale com o estabelecimento onde você é atendido.";
/**
 * Vincular (R031): o Auth trocou o telefone sem mandar código (confirmação
 * automática de telefone, que o passo 0.6 do deploy bloqueia em produção); o
 * banco não prova nem liga nada assim, e não há como confirmar por esta tela.
 */
export const MENSAGEM_VINCULO_SEM_CODIGO =
  "Não conseguimos confirmar o número por SMS, e os seus cadastros não foram ligados. Fale com o estabelecimento onde você é atendido.";

/**
 * Lista de espera (20261124003590): o Auth não manda SMS para o número que já é o da conta, então repetir não adianta. Quem está
 * assim é contado antes do deploy (passo 319 do pré-voo).
 */
export const MENSAGEM_NUMERO_JA_NA_CONTA =
  "Este número já está na sua conta, mas não dá para confirmá-lo por aqui. Use outro número seu ou, para ser avisado, fale direto com o estabelecimento.";

/** Avisos de /app/perfil depois de vincular os cadastros pelo telefone (R031). */
export const AVISO_VINCULO_NENHUM =
  "Telefone confirmado, mas nenhum cadastro com este número foi ligado. Se você é cliente de um estabelecimento, peça para ele conferir o seu cadastro.";
export const AVISO_VINCULO_A_CONFIRMAR =
  "Telefone confirmado. O seu cadastro aparece aqui depois que o estabelecimento confirmar que é seu.";
export const AVISO_VINCULO_SEM_CONFERIR =
  "Telefone confirmado. Não conseguimos conferir os seus cadastros agora; recarregue a página daqui a pouco.";

/** Espera antes de pedir outro SMS (o Auth recusa antes de 60 s: GOTRUE_SMS_MAX_FREQUENCY). */
export const ESPERA_PARA_REENVIAR_S = 60;
/** Maior espera que a tela aceita do Auth (10 min, a janela do limite do hook). */
const ESPERA_MAXIMA_S = 600;
/** Tamanho do código do SMS (GOTRUE_SMS_OTP_LENGTH, padrão 6). */
export const TAMANHO_DO_CODIGO = 6;

/** Avisos de /app/perfil depois do código certo (R111). */
export const AVISO_TROCADO =
  "Telefone trocado. As mensagens do estabelecimento passam a ir para este número.";
export const AVISO_CONFLITO =
  "Telefone da conta trocado. O cadastro em um dos estabelecimentos ainda mostra o número antigo; o estabelecimento vai conferir.";
export const AVISO_SEM_CONFERIR =
  "Telefone da conta trocado. Não conseguimos conferir o cadastro no estabelecimento agora; recarregue a página daqui a pouco.";

type NumeroNovo =
  | { ok: true; nacional: string; paraOAuth: string }
  | { ok: false; mensagem: string };

/**
 * Confere o número digitado antes de gastar um SMS (R109): só Brasil com DDD
 * (a mesma regra da ficha) e diferente dos números que a pessoa já tem (o da
 * ficha e o da conta). O Auth recebe 55 + DDD + número.
 */
export function conferirNumeroNovo(
  digitado: string,
  atuais: ReadonlyArray<string | null | undefined>,
): NumeroNovo {
  const nacional = telefoneNacional(digitado);
  if (!nacional) return { ok: false, mensagem: MENSAGEM_SMS_FORA_DO_BRASIL };
  if (atuais.some((atual) => telefoneNacional(atual) === nacional)) {
    return { ok: false, mensagem: MENSAGEM_MESMO_TELEFONE };
  }
  return { ok: true, nacional, paraOAuth: `55${nacional}` };
}

/**
 * Número na forma da ficha para a própria pessoa conferir o que digitou:
 * "61987654321" vira "(61) 98765-4321"; "6133334444" vira "(61) 3333-4444".
 */
export function telefoneLegivel(nacional: string): string {
  const d = soDigitos(nacional);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return d;
}

/** Só os dígitos do código; o Auth usa 6. */
export function codigoDigitado(valor: string): string {
  return valor.replace(/\D/g, "").slice(0, 10);
}

/** O que interessa do erro do Auth (AuthError do supabase-js ou falha de rede). */
export type ErroDoAuth = { message?: string; code?: string; status?: number };

/** Frases do hook de SMS que o Auth repassa como vieram (hookserrors do GoTrue). */
const FRASES_DO_HOOK = new Set<string>([
  MENSAGEM_SMS_INDISPONIVEL,
  MENSAGEM_SMS_TENTE_DE_NOVO,
  MENSAGEM_SMS_JA_PEDIDO,
  MENSAGEM_SMS_MUITAS_TENTATIVAS,
  MENSAGEM_SMS_FORA_DO_BRASIL,
]);

/** Erro ao pedir o SMS (`updateUser({ phone })`). */
export function mensagemAoPedirCodigo(erro: ErroDoAuth | null | undefined): string {
  const mensagem = erro?.message ?? "";
  if (FRASES_DO_HOOK.has(mensagem) || EH_MENSAGEM_DE_ESPERA.test(mensagem)) return mensagem;
  if (erro?.code === "phone_exists") return MENSAGEM_NUMERO_NAO_PODE;
  if (erro?.code === "validation_failed") return MENSAGEM_SMS_FORA_DO_BRASIL;
  if (
    erro?.status === 429 ||
    erro?.code === "over_sms_send_rate_limit" ||
    erro?.code === "over_request_rate_limit"
  ) {
    return MENSAGEM_SMS_MUITAS_TENTATIVAS;
  }
  return MENSAGEM_SMS_INDISPONIVEL;
}

/**
 * O código pode já ter saído por outro pedido do mesmo número: o hook diz isso, ou o Auth manda esperar os segundos que faltam.
 * A tela confere então se o número pendente é mesmo este e segue para o código.
 */
export function podeJaTerSaido(erro: ErroDoAuth): boolean {
  return erro.message === MENSAGEM_SMS_JA_PEDIDO || /after \d+ seconds?/i.test(erro.message ?? "");
}

/** Erro ao confirmar o código (`verifyOtp` do tipo `phone_change`). */
export function mensagemAoConfirmar(erro: ErroDoAuth | null | undefined): string {
  if (erro?.code === "otp_expired" || erro?.status === 403) return MENSAGEM_CODIGO_INVALIDO;
  if (erro?.code === "phone_exists") return MENSAGEM_NUMERO_NAO_PODE;
  if (erro?.status === 429 || erro?.code === "over_request_rate_limit") {
    return MENSAGEM_SMS_MUITAS_TENTATIVAS;
  }
  return MENSAGEM_NAO_CONFIRMOU;
}

/**
 * Aviso depois da troca confirmada, pelo que as fichas da conta mostram agora.
 * O banco leva o número novo a todas na mesma transação da confirmação; numa
 * loja em que o número novo já é de outra ficha, a ficha fica com o antigo e o
 * par vai para a conciliação (R104). Só diz "trocado" quando TODAS as fichas
 * têm o número novo; sem conseguir ler (null) ou sem ficha, não afirma nada sobre a loja.
 */
export function avisoDepoisDaTroca(
  fichas: ReadonlyArray<{ phone: string | null }> | null,
  nacional: string,
): string {
  // sem ler, ou sem ficha nenhuma: nada para afirmar sobre a loja
  if (!fichas || fichas.length === 0) return AVISO_SEM_CONFERIR;
  return fichas.every((f) => telefoneNacional(f.phone) === nacional)
    ? AVISO_TROCADO
    : AVISO_CONFLITO;
}

/**
 * Aviso depois de vincular (R031): quantas fichas da conta têm agora o número
 * confirmado. A ligação é do banco, na mesma transação da confirmação
 * (brizu_cadastro_ligar); uma ficha pode ficar de fora pelas regras da loja
 * (outra conta, prazo da última visita), e aí o aviso manda falar com ela.
 */
export function avisoDepoisDeVincular(
  fichas: ReadonlyArray<{ phone: string | null }> | null,
  nacional: string,
  // ligado mas ainda fechado (3336): a ficha não se lê, e "nenhum" não seria verdade
  aConfirmar = false,
): string {
  if (!fichas) return AVISO_VINCULO_SEM_CONFERIR;
  const ligadas = fichas.filter((f) => telefoneNacional(f.phone) === nacional).length;
  if (ligadas === 0) return aConfirmar ? AVISO_VINCULO_A_CONFIRMAR : AVISO_VINCULO_NENHUM;
  return ligadas === 1
    ? "Pronto: 1 cadastro com este número está na sua conta."
    : `Pronto: ${ligadas} cadastros com este número estão na sua conta.`;
}

/** Navegador sem rede: não adianta pedir SMS nem confirmar código. */
export function semRede(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/**
 * Segundos que o Auth pede para esperar ("... only request this after 42
 * seconds."). Sem o número na frase, a espera padrão.
 */
export function segundosParaReenviar(erro: ErroDoAuth | null | undefined): number {
  const achado = /after (\d+) seconds?/i.exec(erro?.message ?? "");
  const segundos = achado ? Number(achado[1]) : ESPERA_PARA_REENVIAR_S;
  return Math.min(Math.max(segundos, 1), ESPERA_MAXIMA_S);
}
