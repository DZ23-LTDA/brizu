/**
 * O que a equipe lê quando uma mensagem do Atendimento não sai: uma frase que diz o que
 * fazer, nunca o código. O código fica na fila e na dead-letter, para quem opera.
 *
 * Módulo puro: o worker grava a frase, e a tela passa por aqui o que estiver gravado
 * (linha antiga pode ter o código).
 */
import { AVISO_DE_ENVIO_PERMANENTE, motivoPermanente } from "@/lib/realtime/erro-permanente";

const NAO_SAIU = "Esta mensagem não saiu";

export const AVISOS_DE_ENVIO = {
  desconectado: `${NAO_SAIU}: o WhatsApp do estabelecimento está desconectado. Peça a quem administra para reconectar e envie de novo.`,
  indisponivel: `${NAO_SAIU}: o WhatsApp está indisponível agora. Tente de novo em alguns minutos.`,
  conexaoVencida: `${NAO_SAIU}: a conexão com o WhatsApp venceu. Peça a quem administra o WhatsApp do estabelecimento para conectar de novo.`,
  numero: `${NAO_SAIU}: o WhatsApp não aceitou este número. Confira o telefone do cliente.`,
  numeroSaiu: `${NAO_SAIU}: este telefone saiu da conta do cliente e pode ser de outra pessoa. Confira com ele e confirme o número na ficha.`,
  arquivo: `${NAO_SAIU}: o WhatsApp não aceitou este arquivo. Envie um menor ou em outro formato.`,
  janela: `${NAO_SAIU}: o WhatsApp só permite responder até 24 horas depois da última mensagem do cliente. Espere ele escrever ou ligue para ele.`,
  padrao: `${NAO_SAIU}. Tente de novo em alguns minutos.`,
} as const;

/** Pode ter saído: a tela nunca oferece o reenvio aqui. */
export const AVISO_DE_ENVIO_INCERTO =
  "Não confirmamos se esta mensagem chegou. Confira no WhatsApp antes de reenviar, para o cliente não receber duas vezes.";

/** A resposta automática que não saiu porque a vez dela na fila venceu. */
export const NINGUEM_RESPONDEU =
  "Esta mensagem não foi enviada, e o cliente está sem resposta. Assuma a conversa e responda.";

/** A resposta de uma regra que perdeu a vez: a equipe assumiu, ou a fila atrasou. */
export const REGRA_NAO_RESPONDEU =
  "Esta resposta automática não foi enviada. Confira se o cliente já foi respondido.";

/** No lugar de "Tentar novamente", quando a mensagem levava um link do horário que não abre mais. */
export const LINK_QUE_NAO_VALE =
  "Esta mensagem tinha o link do horário, que não vale mais. Escreva uma nova, sem o link.";

/** O banco troca o código do link por "…" na mensagem guardada (brizu_esconder_codigo_do_link). */
export function temLinkEscondido(corpo: string): boolean {
  return corpo.includes("/horario#t=…");
}

const FRASES = new Set<string>([
  ...Object.values(AVISOS_DE_ENVIO),
  AVISO_DE_ENVIO_PERMANENTE,
  NINGUEM_RESPONDEU,
  REGRA_NAO_RESPONDEU,
]);

/** Os motivos do hub, depois do código do provedor ("whatsapp_evolution_recusou:numero"). */
const POR_MOTIVO = new Map<string, string>([
  ["not_connected", AVISOS_DE_ENVIO.desconectado],
  ["no_instance", AVISOS_DE_ENVIO.desconectado],
  ["instancia", AVISOS_DE_ENVIO.desconectado],
  ["provider_unreachable", AVISOS_DE_ENVIO.indisponivel],
  ["provider_not_configured", AVISOS_DE_ENVIO.indisponivel],
  ["status_check_failed", AVISOS_DE_ENVIO.indisponivel],
  ["passageiro", AVISOS_DE_ENVIO.indisponivel],
  ["acesso", AVISOS_DE_ENVIO.indisponivel],
  ["whatsapp_meta_limite", AVISOS_DE_ENVIO.indisponivel],
  ["token", AVISOS_DE_ENVIO.conexaoVencida],
  ["numero", AVISOS_DE_ENVIO.numero],
  ["formato", AVISOS_DE_ENVIO.padrao],
  ["arquivo", AVISOS_DE_ENVIO.arquivo],
  ["janela", AVISOS_DE_ENVIO.janela],
  // o banco falhou antes do envio
  ["whatsapp_reply_read_failed", AVISOS_DE_ENVIO.padrao],
  ["whatsapp_reply_not_found", AVISOS_DE_ENVIO.padrao],
  ["whatsapp_media_read_failed", AVISOS_DE_ENVIO.padrao],
  ["whatsapp_conversation_read_failed", AVISOS_DE_ENVIO.padrao],
  ["whatsapp_shop_read_failed", AVISOS_DE_ENVIO.padrao],
  ["whatsapp_envio_reserva_falhou", AVISOS_DE_ENVIO.padrao],
  ["portao_indisponivel", AVISOS_DE_ENVIO.padrao],
  ["envio_bloqueado", AVISOS_DE_ENVIO.padrao],
  ["numero_saiu_da_conta", AVISOS_DE_ENVIO.numeroSaiu],
]);

/** Com o motivo depois, os três só saem do hub quando nada saiu; sem ele, não provam. */
const CODIGO_DO_HUB =
  /^(?:whatsapp_evolution_delivery_failed|whatsapp_evolution_recusou|whatsapp_meta_delivery_failed):/;

/**
 * Só diz "não saiu" para o erro que prova isso; o resto pede para conferir antes. Serve ao
 * worker e à tela: a Sofia grava como falha também o envio sem confirmação ("send_error"), e
 * outros avisos não gravam o motivo.
 */
export function avisoDeEnvio(erro: string | null): string {
  const texto = erro?.trim() ?? "";
  if (FRASES.has(texto)) return texto;
  const porMotivo = POR_MOTIVO.get(texto.replace(CODIGO_DO_HUB, ""));
  if (porMotivo) return porMotivo;
  // frases do hub sobre a configuração da Meta
  if (texto.startsWith("O token da Meta salvo")) return AVISOS_DE_ENVIO.conexaoVencida;
  if (texto.startsWith("Meta Cloud API não configurada")) return AVISOS_DE_ENVIO.desconectado;
  if (CODIGO_DO_HUB.test(texto)) return AVISOS_DE_ENVIO.padrao;
  return motivoPermanente(texto) ? AVISO_DE_ENVIO_PERMANENTE : AVISO_DE_ENVIO_INCERTO;
}
