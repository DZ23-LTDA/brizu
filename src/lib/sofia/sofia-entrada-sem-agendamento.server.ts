import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { OPERACIONAL } from "@/lib/atendimento/finalidade-do-envio";
import { MENSAGEM_LOJA_SEM_AGENDAMENTO } from "@/lib/atendimento/ficha-pelo-whatsapp.server";
import { logger } from "@/lib/infra/logger";
import { PULO_FORA_DO_PRAZO, type ConferirPrazo } from "@/lib/sofia/sofia-prazo";

/**
 * Loja com o WhatsApp no plano, mas com a agenda ou o agendamento online
 * bloqueados (inclui a carência de pagamento atrasado, que pausa o
 * 'link_agendamento'): F26, etapa 5, fatia B. A Sofia não chama a IA (ela
 * conduziria até um agendamento que o banco recusa). O cliente recebe a frase
 * NEUTRA da loja somente leitura (MENSAGEM_LOJA_SEM_AGENDAMENTO: nada de plano,
 * pagamento ou assinatura) e a conversa vai para a equipe no Atendimento.
 * Com o WhatsApp FORA do plano, a Sofia segue calada (decisão de 2026-12-11).
 *
 * "Uma vez": no máximo UMA frase por conversa a cada 24 h, sem corrida:
 * - RESERVA ATÔMICA: passar a conversa para a equipe é um UPDATE condicional
 *   (human_requested de false para true). Entre itens concorrentes da fila (três
 *   mensagens seguidas, reentrega), só um consegue, e só ele envia; os outros
 *   saem sem enviar. As mensagens seguintes já saem por "human_requested".
 * - JANELA DE 24 h: se a equipe devolver a conversa (human_requested false), a
 *   frase que já saiu nas últimas 24 h segura uma nova. Conta a frase gravada
 *   como 'queued', 'sent', 'delivered' ou 'read'; só 'failed' não conta.
 * - REGISTRO ANTES DO ENVIO: a saída é gravada como 'queued' ANTES de chamar o
 *   provedor e vira 'sent' ou 'failed' depois. Se o processo cair entre o envio
 *   e a atualização, a linha 'queued' conta na janela e nada é reenviado. Sem
 *   conseguir gravar a intenção, não envia (a conversa já está com a equipe).
 * - Depois da reserva, a frase não se repete sozinha: se a gravação da intenção
 *   ou o envio falharem de forma comprovada, a conversa já está com a equipe
 *   (nova tentativa da fila sai por "human_requested"). Antes da reserva (falha
 *   ao conferir a janela ou ao reservar), nada é marcado e a fila tenta de novo.
 */
const MOTIVO_LOJA_SEM_AGENDAMENTO_NA_ENTRADA = "loja_sem_agendamento_na_entrada";
export const JANELA_DO_AVISO_MS = 24 * 60 * 60 * 1000;

/** Pulo terminal (a fila não repete o item): a frase já saiu, ou outro item a envia. */
export const PULO_JA_AVISADA = "loja_sem_agendamento_ja_avisada";
/** Pulo NÃO terminal (a fila tenta de novo): falha de banco antes de reservar. */
export const PULO_CONFERENCIA_FALHOU = "loja_sem_agendamento_conferencia_falhou";
/** Pulo terminal: reservou para a equipe, mas não conseguiu gravar a intenção (não envia). */
export const PULO_SEM_REGISTRO = "loja_sem_agendamento_sem_registro";

type Resultado = { ok: boolean; skipped?: string; text?: string };

/**
 * A frase já saiu (ou está saindo) nesta conversa nas últimas 24 h? null quando
 * a consulta falhou.
 */
async function avisoNaEntradaJaSaiu(
  shopId: string,
  conversaId: string,
  agora: Date = new Date(),
): Promise<boolean | null> {
  try {
    const { data, error } = await supabaseAdmin
      .from("whatsapp_messages")
      .select("id")
      .eq("conversation_id", conversaId)
      .eq("shop_id", shopId)
      .eq("direction", "outbound")
      .eq("body", MENSAGEM_LOJA_SEM_AGENDAMENTO)
      .neq("status", "failed")
      .gte("created_at", new Date(agora.getTime() - JANELA_DO_AVISO_MS).toISOString())
      .limit(1);
    if (error) return null;
    return (data ?? []).length > 0;
  } catch {
    return null;
  }
}

/**
 * Reserva atômica: marca a conversa para a equipe só se ainda não estava, sem
 * atendente e não fechada. true = este item reservou; false = outro item já
 * marcou, ou um atendente assumiu ou fechou a conversa (nada sai); null = erro
 * de banco.
 */
async function reservarConversa(
  shopId: string,
  conversaId: string,
  agora: Date,
): Promise<boolean | null> {
  try {
    const { data, error } = await supabaseAdmin
      .from("whatsapp_conversations")
      .update({ human_requested: true, human_requested_at: agora.toISOString() })
      .eq("id", conversaId)
      .eq("shop_id", shopId)
      .eq("human_requested", false)
      // os estados que autorizam a resposta, de novo e na mesma gravação: se um
      // atendente assumiu ou fechou a conversa durante a conferência, nada sai
      .is("assigned_to", null)
      .not("status", "in", "(closed,archived)")
      .select("id");
    if (error) return null;
    return (data ?? []).length > 0;
  } catch {
    return null;
  }
}

/** O que a equipe lê no Atendimento, na mensagem que não saiu porque a vez do item venceu. */
export const NINGUEM_RESPONDEU =
  "Esta mensagem não foi enviada, e o cliente está sem resposta. Assuma a conversa e responda.";

/**
 * Responde na entrada à loja sem agendamento: reserva a conversa (que passa para
 * a equipe e aparece no Atendimento) e envia a frase neutra, no máximo uma vez a
 * cada 24 h por conversa.
 */
export async function responderLojaSemAgendamento(
  shopId: string,
  conversaId: string,
  telefone: string,
  agora: Date = new Date(),
  /** Item da fila: o prazo de 15 min do recebimento (R50), conferido antes de agir. */
  noPrazo?: ConferirPrazo,
): Promise<Resultado> {
  const jaSaiu = await avisoNaEntradaJaSaiu(shopId, conversaId, agora);
  if (jaSaiu === null) {
    // sem a janela, não envia e NÃO marca a conversa: a fila tenta de novo e a
    // nova tentativa chega aqui (com a conversa marcada, ela sairia por
    // "human_requested" sem nunca responder)
    logger.warn("[sofia] loja sem agendamento: não consegui conferir a janela do aviso", {
      shopId,
      conversaId,
    });
    return { ok: false, skipped: PULO_CONFERENCIA_FALHOU };
  }
  // fora do prazo: nem reserva a conversa nem envia a frase (a mensagem segue
  // no Atendimento para a equipe)
  if (noPrazo && !(await noPrazo())) return { ok: false, skipped: PULO_FORA_DO_PRAZO };
  const reservou = await reservarConversa(shopId, conversaId, agora);
  if (reservou === null) {
    logger.warn("[sofia] loja sem agendamento: não consegui reservar a conversa", {
      shopId,
      conversaId,
    });
    return { ok: false, skipped: PULO_CONFERENCIA_FALHOU };
  }
  logger.info("[ficha-pelo-whatsapp] atendimento passado para a equipe", {
    shopId,
    conversaId,
    motivo: MOTIVO_LOJA_SEM_AGENDAMENTO_NA_ENTRADA,
    marcou: reservou,
  });
  // outro item reservou primeiro (ele envia), ou a frase já saiu nas 24 h
  if (!reservou || jaSaiu) return { ok: false, skipped: PULO_JA_AVISADA };

  const texto = MENSAGEM_LOJA_SEM_AGENDAMENTO;
  const intencao = await supabaseAdmin
    .from("whatsapp_messages")
    .insert({
      conversation_id: conversaId,
      shop_id: shopId,
      direction: "outbound",
      body: texto,
      status: "queued",
      external_id: null,
      sent_by: null,
    })
    .select("id")
    .maybeSingle();
  const idSaida = (intencao.data as { id?: string } | null)?.id;
  if (intencao.error || !idSaida) {
    logger.warn("[sofia] loja sem agendamento: sem registrar a saída, a frase não foi enviada", {
      shopId,
      conversaId,
    });
    return { ok: false, skipped: PULO_SEM_REGISTRO };
  }

  const { sendTextForShop } = await import("../atendimento/evolution.server");
  const envio = await sendTextForShop(shopId, telefone, texto, {
    finalidade: OPERACIONAL,
    // de novo, colado ao POST: a vez ainda é deste item (ou ninguém escreveu durante o teste de voz).
    // Erro na conferência também é "não sai": lançar daqui deixaria a frase "Na fila" para sempre
    antesDoPost: noPrazo
      ? async () => ((await noPrazo("confirmar").catch(() => false)) ? null : PULO_FORA_DO_PRAZO)
      : undefined,
  });
  // 'send_error' é INCERTO (o pedido saiu, sem confirmação de recebimento): a
  // linha fica 'queued' com a marca que o Atendimento mostra como "Confirmação
  // pendente", e conta na janela. Só a falha comprovada ANTES do envio
  // (provedor não configurado, instância indisponível) vira 'failed'
  const incerto = !envio.sent && envio.skipped === "send_error";
  const atualizacao = await supabaseAdmin
    .from("whatsapp_messages")
    .update(
      envio.sent
        ? { status: "sent", external_id: envio.externalId ?? null }
        : incerto
          ? { error: "delivery_confirmation_pending:send_error" }
          : {
              status: "failed",
              error:
                envio.skipped === PULO_FORA_DO_PRAZO
                  ? NINGUEM_RESPONDEU
                  : (envio.skipped ?? "send_failed"),
            },
    )
    .eq("id", idSaida)
    .eq("shop_id", shopId);
  if (atualizacao.error) {
    // a linha fica 'queued': conta na janela, e nada é reenviado
    logger.warn("[sofia] loja sem agendamento: não atualizei o status da frase", {
      shopId,
      conversaId,
      enviada: envio.sent,
    });
  }
  if (!envio.sent) {
    // sem reenvio automático (decisão do orquestrador, 2026-12-14): a conversa já
    // está com a equipe, que vê a mensagem do cliente; reenviar poderia duplicar
    logger.warn("[sofia] loja sem agendamento: a frase neutra não foi confirmada", {
      shopId,
      conversaId,
      mensagemId: idSaida,
      motivo: envio.skipped ?? "send_failed",
      situacao: incerto ? "confirmacao_pendente" : "falhou_antes_do_envio",
      reenvio: "nenhum; conversa com a equipe",
    });
  }
  if (envio.sent) {
    await supabaseAdmin
      .from("whatsapp_conversations")
      .update({ last_message_preview: texto.slice(0, 120), last_message_at: agora.toISOString() })
      .eq("id", conversaId)
      .eq("shop_id", shopId);
  }
  return envio.sent
    ? { ok: true, text: texto }
    : { ok: false, skipped: envio.skipped, text: texto };
}
