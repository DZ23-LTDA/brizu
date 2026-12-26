/**
 * Erros que nenhuma nova tentativa resolve: configuração ausente ou dado que
 * não existe mais. O worker do outbox não os retenta (cada retentativa gastaria
 * uma vaga do lote, atrasando eventos que valem), e o evento vai para a
 * dead-letter com o motivo, visível para quem opera.
 *
 * Módulo puro (sem servidor), para os testes usarem direto.
 */
export const MOTIVOS_PERMANENTES = [
  {
    codigo: "push_not_configured",
    motivo: "push sem chaves VAPID neste servidor",
  },
  {
    codigo: "google_upsert_failed:appointment_not_found",
    motivo: "o agendamento não existe mais no banco",
  },
  {
    codigo: "google_upsert_failed:no_token",
    motivo: "a conta Google da loja não tem token de acesso",
  },
  {
    codigo: "whatsapp_reply_payload_invalid",
    motivo: "o evento veio sem texto ou sem a mensagem",
  },
  {
    codigo: "whatsapp_reply_text_mismatch",
    motivo: "o texto do evento não é o da mensagem gravada",
  },
  {
    codigo: "whatsapp_media_caption_mismatch",
    motivo: "a legenda do evento não é a da mensagem gravada",
  },
  {
    codigo: "whatsapp_media_file_mismatch",
    motivo: "o nome ou o tipo do arquivo do evento não é o do pedido gravado",
  },
  {
    codigo: "whatsapp_conversation_not_found",
    motivo: "a conversa não existe neste estabelecimento",
  },
] as const;

/**
 * O que a equipe lê na conversa quando a resposta termina por um destes erros. O código e
 * o motivo ficam na fila e na dead-letter, para quem opera.
 */
export const AVISO_DE_ENVIO_PERMANENTE =
  "Esta mensagem não saiu. Confira o texto ou o arquivo e envie de novo.";

/**
 * O motivo permanente da mensagem de erro, ou null se o erro pode ser retentado.
 * Casa pelo INÍCIO da mensagem (as mensagens vêm do nosso código): um erro
 * passageiro que apenas cita o código no meio não vira permanente.
 */
export function motivoPermanente(mensagem: string): string | null {
  const achado = MOTIVOS_PERMANENTES.find((m) => mensagem.startsWith(m.codigo));
  return achado ? `permanente: ${achado.codigo} (${achado.motivo})` : null;
}
