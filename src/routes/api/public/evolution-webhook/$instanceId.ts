import { CHAMANDO_ATENDENTE } from "@/lib/atendimento/mensagens-whatsapp";
import { RESPOSTA } from "@/lib/atendimento/finalidade-do-envio";
import { numeroBloqueado } from "@/lib/atendimento/numero-bloqueado.server";
import { ehPedidoDeSair } from "@/lib/atendimento/pedido-de-sair";
import {
  conferirConexaoDaProva,
  receberProvaDoNumero,
} from "@/lib/atendimento/prova-do-numero.server";
import type { Saida } from "@/lib/atendimento/sair-das-ofertas.server";
import { citadasDoEvento } from "@/lib/atendimento/citadas-do-evento";
import { comTentativas } from "@/lib/infra/com-tentativas";
import { logger } from "@/lib/infra/logger";
import { perguntaSeERobo } from "@/lib/sofia/sofia-apresentacao";
import { lerCorpoAte } from "@/lib/infra/corpo-limitado";
import { iguaisEmTempoConstante } from "@/lib/seguranca/assinatura.server";
import { createFileRoute } from "@tanstack/react-router";
import type { Json } from "@/integrations/supabase/types-helpers";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { ehRespostaDeConfirmacao, textoDaPresencaConfirmada } from "@/lib/presenca";
import {
  countWebhookMessages as parseCountWebhookMessages,
  extractBody as parseExtractBody,
  extractPhone as parseExtractPhone,
  extractPhoneFromJid as parseExtractPhoneFromJid,
  normalizeTextForIntent as parseNormalizeTextForIntent,
  type EvolutionMessageContent,
} from "@/lib/atendimento/evolution-message-parse";

/**
 * Webhook Evolution API — recebe eventos de QUALQUER instância (URL inclui o instanceName).
 * Isolamento multi-tenant: shop_id SEMPRE resolvido por shops.whatsapp_instance_name = params.instanceId,
 * nunca por dado vindo do payload.
 */

type EvolutionEvent = {
  event?: string;
  instance?: string;
  data?: unknown;
  apikey?: string;
};
type MessageKey = { id?: string; remoteJid?: string; remoteJidAlt?: string; fromMe?: boolean };
type EvolutionMessageStatusUpdate = {
  key?: MessageKey;
  keyId?: string;
  messageId?: string;
  status?: string;
  update?: {
    key?: MessageKey;
    keyId?: string;
    messageId?: string;
    status?: string;
  };
};
type EvolutionMessage = {
  key?: MessageKey;
  pushName?: string;
  messageTimestamp?: number | string;
  message?: EvolutionMessageContent;
};

export const EVOLUTION_WEBHOOK_MAX_BYTES = 512 * 1024;

class EvolutionWebhookBodyTooLargeError extends Error {
  constructor() {
    super("Evolution webhook body too large");
    this.name = "EvolutionWebhookBodyTooLargeError";
  }
}

class InvalidEvolutionWebhookPayloadError extends Error {}
/** Ainda não dá para atender: o motor reenvia (503). Não é falha nossa, então não vira alerta. */
class ReenviarMaisTarde extends Error {}

async function readEvolutionWebhookBody(request: Request): Promise<string> {
  const corpo = await lerCorpoAte(request, EVOLUTION_WEBHOOK_MAX_BYTES);
  if (corpo === null) throw new EvolutionWebhookBodyTooLargeError();
  // o código do link do horário sai aqui, antes de tudo: mensagem, prévia, fila
  // da Sofia e registros nunca o veem (no banco só existe o hash)
  return corpo.replace(/(horario#t=)[A-Za-z0-9_-]+/g, "$1…");
}

// Helpers puros reexportados de @/lib/atendimento/evolution-message-parse (mantém assinaturas internas)
const extractPhoneFromJid = parseExtractPhoneFromJid;
const extractPhone = parseExtractPhone;
const extractBody = parseExtractBody;
const countWebhookMessages = parseCountWebhookMessages;

type AdminClient = Awaited<ReturnType<typeof getAdmin>>;
async function getAdmin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

type RpcError = { message: string; code?: string };
type UntypedRpc = (
  name: string,
  params: Record<string, unknown>,
) => Promise<{ data: unknown; error: RpcError | null }>;

async function callAdminRpc<T>(
  admin: AdminClient,
  name: string,
  params: Record<string, unknown>,
): Promise<{ data: T | null; error: RpcError | null }> {
  const rpc = admin.rpc as unknown as UntypedRpc;
  return (await rpc.call(admin, name, params)) as { data: T | null; error: RpcError | null };
}

const normalizeTextForIntent = parseNormalizeTextForIntent;

function isHumanHandoffRequest(text: string | null | undefined): boolean {
  const body = normalizeTextForIntent(text);
  if (!body) return false;
  const pede =
    /\b(falar|fala|chama|chamar|quero|preciso|passa|passar|transferir|transfere|me transfere|atendimento)\b.*\b(humano|atendente|pessoa|responsavel|gerente|dono|suporte)\b/.test(
      body,
    );
  // "você é humano?" é pergunta, respondida com a verdade, e não um pedido
  return (
    pede || (/\b(humano|atendente|gerente|responsavel)\b/.test(body) && !perguntaSeERobo(text))
  );
}

/** Só os ids das mensagens do evento (nunca texto, telefone ou nome). */
function idsDasMensagens(dados: unknown): string[] {
  const lista = Array.isArray(dados)
    ? dados
    : dados && typeof dados === "object" && "messages" in dados
      ? (dados as { messages?: unknown }).messages
      : [dados];
  if (!Array.isArray(lista)) return [];
  return lista
    .map((m) => m as { key?: { id?: unknown }; keyId?: unknown } | null)
    .map((m) =>
      typeof m?.key?.id === "string" ? m.key.id : typeof m?.keyId === "string" ? m.keyId : null,
    )
    .filter((id): id is string => id !== null)
    .slice(0, 100);
}

async function notifyHumanHandoff(
  admin: AdminClient,
  params: {
    shopId: string;
    conversationId: string;
  },
) {
  const since = new Date(Date.now() - 10 * 60_000).toISOString();
  const { data: existing } = await admin
    .from("platform_notifications")
    .select("id")
    .eq("kind", "whatsapp.human_handoff")
    .eq("source_shop_id", params.shopId)
    .eq("metadata->>conversation_id", params.conversationId)
    .gte("created_at", since)
    .limit(1);

  if ((existing ?? []).length > 0) return;

  const { error: semAviso } = await admin.from("platform_notifications").insert({
    kind: "whatsapp.human_handoff",
    severity: "warning",
    title: "Cliente pediu atendente humano",
    // sem nome, telefone nem prévia: a cópia sobreviveria à anonimização (R64-C); a conversa é a fonte
    message: "Um cliente pediu para falar com um atendente no WhatsApp.",
    source_shop_id: params.shopId,
    metadata: { conversation_id: params.conversationId },
  });
  // cópia para a plataforma: o pedido já está na conversa
  if (semAviso) {
    logger.error("[evolution-webhook] falha ao criar notificação de atendente", semAviso);
  }

  await admin
    .from("whatsapp_message_logs")
    .insert({
      shop_id: params.shopId,
      conversation_id: params.conversationId,
      kind: "human_handoff:requested",
      level: "warn",
      source: "webhook",
      payload: {},
    })
    .then(
      () => {},
      () => {},
    );
}

/** A mensagem já foi guardada por uma entrega anterior? Sem resposta do banco, reenviar. */
async function jaGuardada(admin: AdminClient, shopId: string, externalId: string) {
  const { data, error } = await admin
    .from("whatsapp_messages")
    .select("id")
    .eq("shop_id", shopId)
    .eq("external_id", externalId)
    .maybeSingle();
  if (error) throw new Error("mensagem_guardada_nao_conferida");
  return !!data;
}

/**
 * Pedido de atendente, marcado ANTES de a mensagem ser guardada: se não gravar,
 * a entrega é recusada e o reenvio chega como mensagem nova, com tudo por fazer.
 */
async function marcarPedidoDeAtendente(admin: AdminClient, shopId: string, conversaId: string) {
  const { error } = await comTentativas(() =>
    admin
      .from("whatsapp_conversations")
      .update({
        human_requested: true,
        human_requested_at: new Date().toISOString(),
        ai_paused_until: new Date(Date.now() + 120 * 60_000).toISOString(),
        priority: "alto",
        pipeline_status: "waiting_customer",
      })
      .eq("shop_id", shopId)
      .eq("id", conversaId),
  );
  if (error) {
    logger.error("[evolution-webhook] pedido de atendente não gravado", error);
    throw new Error("pedido_de_atendente_nao_gravado");
  }
}

/**
 * O SAIR não foi gravado: a conversa vai para a equipe com o que fazer, para o
 * pedido não depender só do reenvio. Se isto também falhar, o reenvio tenta tudo.
 */
async function chamarEquipePeloSair(admin: AdminClient, shopId: string, conversaId: string) {
  const AVISO =
    "O cliente pediu para sair das ofertas e houve falha ao registrar. Confira na ficha se elas estão desligadas.";
  const { data, error } = await admin
    .from("whatsapp_conversations")
    .update({ human_requested: true })
    .eq("shop_id", shopId)
    .eq("id", conversaId)
    .select("human_requested_at, aviso_para_equipe, aviso_para_equipe_em")
    .single();
  if (error || !data) {
    logger.error("[evolution-webhook] SAIR: a equipe não foi chamada", error);
    return;
  }
  // o aviso vale enquanto não for anterior ao pedido de atendente
  const desde = data.human_requested_at ?? new Date().toISOString();
  const anterior =
    data.aviso_para_equipe &&
    data.aviso_para_equipe_em &&
    Date.parse(data.aviso_para_equipe_em) >= Date.parse(desde)
      ? data.aviso_para_equipe
      : null;
  if (anterior?.includes(AVISO)) return;
  const { error: semAviso } = await admin
    .from("whatsapp_conversations")
    .update({
      aviso_para_equipe: anterior ? `${anterior} ${AVISO}` : AVISO,
      aviso_para_equipe_em: desde,
    })
    .eq("shop_id", shopId)
    .eq("id", conversaId);
  if (semAviso) logger.error("[evolution-webhook] SAIR: aviso à equipe não gravado", semAviso);
}

/** "duvida": mais de um horário à espera da resposta; o banco já chamou a equipe (3411) */
type Presenca = {
  resultado: "confirmado" | "ja_confirmado" | "duvida";
  inicio?: string;
  fuso?: string;
};

/**
 * Resposta ao lembrete ("1", "sim"…). Null = não é confirmação: segue para a
 * Sofia como sempre. Falha na leitura também segue, para a mensagem não sumir.
 */
async function confirmarPresenca(
  admin: AdminClient,
  shopId: string,
  phone: string,
): Promise<Presenca | null> {
  const { data, error } = await callAdminRpc<{ resultado: string; inicio?: string; fuso?: string }>(
    admin,
    "brizu_confirmar_presenca",
    { _shop_id: shopId, _telefone: phone },
  );
  if (error) {
    logger.error("[evolution-webhook] falha ao confirmar presença", error);
    return null;
  }
  return data && ["confirmado", "ja_confirmado", "duvida"].includes(data.resultado)
    ? (data as Presenca)
    : null;
}

type Aviso = { body: string; status: "sent" | "failed"; external_id: string | null };

/** Responde ao cliente. Null = nada saiu nem há o que anotar. */
async function enviarAvisoDePresenca(
  shopId: string,
  phone: string,
  presenca: Presenca,
): Promise<Aviso | null> {
  if (presenca.resultado !== "confirmado" || !presenca.inicio || !presenca.fuso) return null;
  try {
    const body = textoDaPresencaConfirmada(presenca.inicio, presenca.fuso);
    const { sendTextForShop } = await import("@/lib/atendimento/evolution.server");
    const sent = await sendTextForShop(shopId, phone, body, { finalidade: RESPOSTA });
    return { body, status: sent.sent ? "sent" : "failed", external_id: sent.externalId ?? null };
  } catch (e) {
    logger.error("[evolution-webhook] falha ao responder a confirmação", e);
    return null;
  }
}

/**
 * "falhou" = não gravou: a mensagem segue para a equipe, sem confirmação, e a
 * entrega é recusada no fim para a Evolution mandar de novo.
 */
async function registrarPedidoDeSair(shopId: string, phone: string) {
  try {
    const { registrarSaida } = await import("@/lib/atendimento/sair-das-ofertas.server");
    return await registrarSaida(shopId, phone);
  } catch (e) {
    logger.error("[evolution-webhook] pedido de saída não registrado", e);
    return "falhou" as const;
  }
}

/**
 * Resposta ao lembrete de um horário que pode ser de quem usava o número antes
 * (3278): vai para a equipe, sem "1" e sem Sofia. Sem a resposta do banco a
 * entrega é recusada e a Evolution manda de novo: seguir daria a mensagem à Sofia.
 */
async function pedeConferencia(
  admin: AdminClient,
  shopId: string,
  phone: string,
  conversaId: string,
): Promise<boolean> {
  const { data, error } = await callAdminRpc<boolean>(admin, "brizu_resposta_a_conferir", {
    _shop_id: shopId,
    _telefone: phone,
    _conversation_id: conversaId,
  });
  if (error) {
    logger.error("[evolution-webhook] resposta a conferir não lida", error);
    throw new Error("resposta_a_conferir_nao_lida");
  }
  return data === true;
}

/** Apagada para todos: falha de leitura é erro (a Evolution reenvia), nunca "não foi apagada". */
async function jaApagada(admin: AdminClient, shopId: string, externalId: string) {
  const { data, error } = await admin
    .from("whatsapp_messages")
    .select("apagada_em")
    .eq("shop_id", shopId)
    .eq("external_id", externalId)
    .maybeSingle();
  if (error) throw new Error("apagamento não conferido");
  return !!data?.apagada_em;
}

async function processMessagesUpsert(
  admin: AdminClient,
  shopId: string,
  instanceName: string,
  payload: unknown,
) {
  const list: EvolutionMessage[] = Array.isArray(payload)
    ? (payload as EvolutionMessage[])
    : payload && typeof payload === "object" && "messages" in payload
      ? ((payload as { messages?: EvolutionMessage[] }).messages ?? [])
      : payload && typeof payload === "object" && "key" in payload
        ? [payload as EvolutionMessage]
        : [];

  // Evolution can bundle text, audio and other message fragments from the same
  // conversation in one delivery. Persist every provider message, but create a
  // single Sofia intent for the last inbound message of each phone in the batch.
  // This preserves the durable outbox without producing two assistant replies.
  const lastInboundByPhone = new Map<string, EvolutionMessage>();
  // 3448: a confirmação do número pedida pela página não é conversa. Vale até sem o número de quem mandou, para a página
  // dizer o que fazer em vez de esperar
  const provas = new Set<EvolutionMessage>();
  for (const candidate of list) {
    if (candidate.key?.fromMe) continue;
    const candidatePhone = extractPhone(candidate.key);
    const { body: texto, media_type: midia } = extractBody(candidate.message);
    if (!midia && (await receberProvaDoNumero(shopId, texto, candidatePhone))) {
      provas.add(candidate);
      continue;
    }
    // a apagada não é a última do lote: senão a anterior ficava sem resposta
    const id = candidate.key?.id;
    if (id && (await jaApagada(admin, shopId, id))) continue;
    if (candidatePhone) lastInboundByPhone.set(candidatePhone, candidate);
  }

  let saidaNaoGravada = false;
  for (const msg of list) {
    const phone = extractPhone(msg.key);
    if (!phone) continue;
    const direction = msg.key?.fromMe ? "outbound" : "inbound";
    let { body } = extractBody(msg.message);
    const { media_type, media_url } = extractBody(msg.message);
    const externalId = msg.key?.id ?? null;
    const contactName = msg.pushName ?? null;
    if (direction === "inbound" && !externalId) {
      throw new InvalidEvolutionWebhookPayloadError("inbound_message_external_id_required");
    }

    // reentrega, ou o aviso passou na frente: nada dela volta, nem o áudio vai ao provedor
    if (externalId && (await jaApagada(admin, shopId, externalId))) continue;

    const { data: conv, error: convErr } = await admin
      .from("whatsapp_conversations")
      .upsert(
        {
          shop_id: shopId,
          phone,
          contact_name: contactName || undefined,
          last_message_at: new Date().toISOString(),
        },
        { onConflict: "shop_id,phone" },
      )
      .select("id")
      .single();
    if (convErr || !conv) {
      logger.error("[evolution-webhook] upsert conv falhou", convErr);
      throw convErr ?? new Error("whatsapp_conversation_upsert_returned_no_row");
    }

    // número bloqueado (3436): a mensagem é guardada para a equipe, sem IA e sem chamado. Sem resposta do banco (null),
    // só o áudio espera: a Sofia confere de novo antes de responder
    const conferido = direction === "inbound" ? await numeroBloqueado(admin, shopId, phone) : false;
    const bloqueado = conferido === true;

    // STT: transcreve o áudio para a Sofia e a equipe lerem como texto. É pago, então
    // só depois de conferir repetição, IA ligada e teto (a conversa já existe aqui).
    if (
      direction === "inbound" &&
      conferido === false &&
      media_type === "audio" &&
      msg.key &&
      externalId
    ) {
      try {
        const { podeTranscreverNaEntrada } = await import("@/lib/sofia/teto-da-ia.server");
        if (await podeTranscreverNaEntrada(shopId, conv.id, externalId)) {
          const { transcribeWhatsAppAudio } = await import("@/lib/atendimento/stt.server");
          const transcript = await transcribeWhatsAppAudio(instanceName, msg.key, {
            shopId,
            userId: null,
          });
          if (transcript) body = `🎙️ ${transcript}`;
        }
      } catch (e) {
        logger.error("[evolution-webhook] stt falhou", e);
      }
    }

    // SAIR (F27-9): vale qualquer mensagem do lote, não só a última. Áudio não
    // conta: a transcrição pode trocar uma palavra. O pedido nunca vai para a
    // Sofia; se a gravação falhar, a equipe vê a mensagem, sem dizer que saiu.
    const pedidoDeSaida = direction === "inbound" && !media_type && ehPedidoDeSair(body);
    let saida: Saida | null = null;
    if (pedidoDeSaida) {
      const pedido = await registrarPedidoDeSair(shopId, phone);
      if (pedido !== "falhou") saida = pedido;
      else {
        saidaNaoGravada = true;
        const { error: semRastro } = await admin.from("whatsapp_message_logs").insert({
          shop_id: shopId,
          conversation_id: conv.id,
          kind: "marketing:opt_out_falhou",
          level: "error",
          source: "webhook",
          payload: {},
        });
        if (semRastro) logger.warn("[evolution-webhook] falha do SAIR não anotada", { shopId });
        await chamarEquipePeloSair(admin, shopId, conv.id);
      }
    }
    const handoffRequested =
      direction === "inbound" && !bloqueado && !provas.has(msg) && isHumanHandoffRequest(body);
    const aConferir =
      direction === "inbound" &&
      lastInboundByPhone.get(phone) === msg &&
      (await pedeConferencia(admin, shopId, phone, conv.id));
    const respondeuAoLembrete =
      !aConferir &&
      direction === "inbound" &&
      !media_type &&
      lastInboundByPhone.get(phone) === msg &&
      ehRespostaDeConfirmacao(body);
    const presenca = respondeuAoLembrete ? await confirmarPresenca(admin, shopId, phone) : null;
    const shouldEnqueueSofia =
      direction === "inbound" &&
      !bloqueado &&
      !handoffRequested &&
      !aConferir &&
      !presenca &&
      !pedidoDeSaida &&
      lastInboundByPhone.get(phone) === msg;
    // A fila da Sofia guarda SÓ o id da mensagem: o evento traz texto, telefone e nome, e a cópia sobreviveria à anonimização
    // (R64-C). O despacho local lê a mensagem pelo id; a central externa recebe um evento remontado do banco na hora.
    // `citadas` vai SEMPRE, vazia ou não: sem ela o banco não aceita a resposta como confirmação de uma proposta da Sofia.
    const sofiaPayload = shouldEnqueueSofia
      ? ({
          event: "messages.upsert",
          instance: instanceName,
          data: { key: { id: externalId } },
          citadas: citadasDoEvento(msg),
        } as unknown as Json)
      : null;
    // O aviso sai antes de a mensagem ser guardada: se a guarda falhar, a
    // reentrega já vem como "ja_confirmado" e não teria outra chance. O banco diz
    // "confirmado" a quem gravou a presença (nunca duas vezes para a mesma).
    const aviso = presenca ? await enviarAvisoDePresenca(shopId, phone, presenca) : null;
    // só para mensagem nova: reentrega não reabre o que a equipe já resolveu
    if (handoffRequested && externalId && !(await jaGuardada(admin, shopId, externalId))) {
      await marcarPedidoDeAtendente(admin, shopId, conv.id);
    }
    const { data: persisted, error: persistError } = await callAdminRpc<
      Array<{
        message_id: string;
        message_inserted: boolean;
        outbox_id: string | null;
        outbox_enqueued: boolean;
      }>
    >(admin, "persist_whatsapp_message_with_sofia_outbox", {
      p_shop_id: shopId,
      p_conversation_id: conv.id,
      p_direction: direction,
      p_body: body,
      p_media_type: media_type,
      p_media_url: media_url,
      p_external_id: externalId,
      p_status: direction === "outbound" ? "sent" : "delivered",
      p_sofia_idempotency_key: shouldEnqueueSofia
        ? `evolution:${instanceName}:${externalId}`
        : null,
      p_sofia_payload: sofiaPayload,
    });
    // anotado depois da mensagem do cliente (ordem da conversa), mesmo que ela
    // tenha falhado; "failed" é o que faz a próxima resposta reenviar o aviso
    if (aviso) {
      const { error: semRegistro } = await admin.from("whatsapp_messages").insert({
        conversation_id: conv.id,
        shop_id: shopId,
        direction: "outbound",
        ...aviso,
      });
      if (aviso.status === "failed" || semRegistro) {
        logger.warn("[evolution-webhook] aviso de presença não saiu ou não foi registrado", {
          shopId,
          situacao: aviso.status,
          erro: semRegistro?.message,
        });
      }
    }
    if (persistError) {
      logger.error("[evolution-webhook] persistência transacional falhou", persistError);
      throw new Error(persistError.message);
    }
    const persistedMessage = persisted?.[0];
    // outbox_id: a vez na fila da Sofia, ou o envio da regra que respondeu no lugar dela (3645)
    if (!persistedMessage?.message_id || (shouldEnqueueSofia && !persistedMessage.outbox_id)) {
      throw new Error("whatsapp_message_or_sofia_outbox_not_secured");
    }
    const duplicateMsg = !persistedMessage.message_inserted;

    if (saida && externalId) {
      const { responderSaida } = await import("@/lib/atendimento/sair-das-ofertas.server");
      await responderSaida({
        shopId,
        phone,
        conversationId: conv.id,
        mensagemId: externalId,
        saida,
      });
    }

    // Handoff humano tem prioridade sobre a Sofia. O trigger do banco marca a
    // conversa, mas fazemos a confirmação/notificação aqui para não depender de
    // polling nem deixar o cliente sem resposta quando a IA é pausada.
    if (handoffRequested && !duplicateMsg) {
      const confirmation = CHAMANDO_ATENDENTE;
      // sem o WhatsApp no plano ninguém consegue responder por aqui: prometer atendente seria falso
      const plano = await admin.rpc("brizu_recurso_liberado", {
        _shop_id: shopId,
        _feature: "whatsapp",
      });
      if (plano.error) logger.error("[evolution-webhook] plano não conferido", plano.error);
      if (plano.data === false) {
        await notifyHumanHandoff(admin, { shopId, conversationId: conv.id });
        continue;
      }
      try {
        const { sendTextForShop } = await import("@/lib/atendimento/evolution.server");
        const sent = await sendTextForShop(shopId, phone, confirmation, {
          finalidade: RESPOSTA,
        });
        const { error: semRegistro } = await admin.from("whatsapp_messages").insert({
          conversation_id: conv.id,
          shop_id: shopId,
          direction: "outbound",
          body: confirmation,
          status: sent.sent ? "sent" : "failed",
          external_id: sent.externalId ?? null,
        });
        if (semRegistro) {
          logger.warn("[evolution-webhook] confirmação de atendente não anotada", { shopId });
        }
        await notifyHumanHandoff(admin, { shopId, conversationId: conv.id });
      } catch (e) {
        logger.error("[evolution-webhook] handoff humano falhou", e);
        await notifyHumanHandoff(admin, { shopId, conversationId: conv.id });
      }
      continue;
    }
  }
  // depois do lote inteiro, para não segurar as outras mensagens
  if (saidaNaoGravada) throw new Error("sair_nao_registrado");
}

async function processContactsUpsert(admin: AdminClient, shopId: string, payload: unknown) {
  const list: Array<{ id?: string; pushName?: string }> = Array.isArray(payload)
    ? (payload as Array<{ id?: string; pushName?: string }>)
    : [];
  let semGravar = false;
  for (const c of list) {
    const phone = extractPhoneFromJid(c.id);
    if (!phone || !c.pushName) continue;
    const { error } = await admin
      .from("whatsapp_conversations")
      .update({ contact_name: c.pushName })
      .eq("shop_id", shopId)
      .eq("phone", phone);
    if (error) semGravar = true;
  }
  // depois do lote inteiro, para não segurar os outros contatos
  if (semGravar) throw new Error("contatos_nao_gravados");
}

async function processConnectionUpdate(shopId: string, payload: unknown) {
  const state =
    payload && typeof payload === "object" && "state" in payload
      ? String((payload as { state?: string }).state ?? "")
      : "";
  // O evento não carrega a generation capturada quando foi emitido. Persisti-lo
  // poderia restaurar `connected` depois de logout/delete; a UI faz probe vivo
  // com generation+binding CAS.
  logger.info("[evolution-webhook] connection.update observado", { shopId, state });
  // o evento só avisa que algo mudou: quem diz se está conectado é a consulta ao vivo (3448)
  if (state === "open" || state === "close") await conferirConexaoDaProva(shopId, true);
}

/** "Apagar para todos": o conteúdo sai também daqui. Falha devolve 500, e a Evolution reenvia. */
async function marcarApagada(admin: AdminClient, shopId: string, externalId: string) {
  const { data, error } = await admin.rpc(
    "brizu_apagar_mensagem_para_todos" as never,
    { _shop_id: shopId, _external_id: externalId } as never,
  );
  if (error) throw new Error("apagar para todos não concluído");
  return data as unknown as number | null;
}

/**
 * O aviso chegou antes da mensagem (ela ainda está sendo transcrita, ou vai ser reentregue): guarda o lugar dela, sem
 * conteúdo, e marca pela mesma rotina. A chave (shop_id, external_id) impede o texto de entrar depois.
 */
async function guardarOLugar(
  admin: AdminClient,
  shopId: string,
  externalId: string,
  chave: MessageKey,
): Promise<boolean> {
  const phone = extractPhone(chave);
  if (!phone) {
    // grupo e transmissão nunca são gravados. O `@lid` sem o número alternativo pode ser: a mensagem chega com ele,
    // e o reenvio do aviso a encontra
    const jid = chave.remoteJid ?? "";
    return !!jid && !jid.includes("@lid") ? true : jaApagada(admin, shopId, externalId);
  }
  // contato novo também: o aviso pode passar na frente da primeira mensagem
  const { data: conv, error: semConversa } = await admin
    .from("whatsapp_conversations")
    .upsert({ shop_id: shopId, phone }, { onConflict: "shop_id,phone" })
    .select("id")
    .single();
  if (semConversa || !conv) throw new Error("apagar para todos não concluído");
  const { error } = await admin.from("whatsapp_messages").insert({
    conversation_id: conv.id,
    shop_id: shopId,
    direction: chave.fromMe ? "outbound" : "inbound",
    external_id: externalId,
    status: chave.fromMe ? "sent" : "delivered",
  });
  // 23505: a mensagem entrou nesse meio-tempo, e a rotina a alcança agora
  if (error && error.code !== "23505") throw new Error("apagar para todos não concluído");
  await marcarApagada(admin, shopId, externalId);
  return true;
}

async function processMessagesDelete(admin: AdminClient, shopId: string, payload: unknown) {
  // na Evolution v2 a chave da mensagem vem solta em data ({ id, remoteJid, fromMe })
  const list = (Array.isArray(payload) ? payload : [payload]) as Array<
    (Omit<MessageKey, "id"> & { id?: unknown; keyId?: unknown; key?: MessageKey }) | null
  >;
  let semLugar = false;
  for (const item of list) {
    const externalId = item?.key?.id ?? item?.keyId ?? item?.id;
    if (typeof externalId !== "string" || !externalId) {
      // reenviar o mesmo corpo não traria o id: fica o aviso, sem telefone nem texto
      logger.warn("[evolution-webhook] messages.delete sem id da mensagem", { shopId });
      continue;
    }
    if (
      (await marcarApagada(admin, shopId, externalId)) === 0 &&
      !(await guardarOLugar(admin, shopId, externalId, (item!.key ?? item) as MessageKey))
    )
      semLugar = true;
  }
  // só depois do lote inteiro: o resto já saiu, e repetir não muda nada nele. O motor desiste na 10ª tentativa
  if (semLugar) throw new ReenviarMaisTarde();
}

async function processMessagesUpdate(admin: AdminClient, shopId: string, payload: unknown) {
  const list: EvolutionMessageStatusUpdate[] = Array.isArray(payload)
    ? (payload as EvolutionMessageStatusUpdate[])
    : payload && typeof payload === "object"
      ? [payload as EvolutionMessageStatusUpdate]
      : [];

  let semGravar = false;
  for (const item of list) {
    // Evolution v2 sends status updates as data.keyId/messageId, while older
    // payloads used data.key.id. Accept both forms, but never fall back to an
    // unrelated field because the external id is the tenant-scoped update key.
    const externalId =
      item.key?.id ??
      item.keyId ??
      item.messageId ??
      item.update?.key?.id ??
      item.update?.keyId ??
      item.update?.messageId;
    if (!externalId) continue;
    const raw = String(item.status ?? item.update?.status ?? "").toUpperCase();
    let status: string | null = null;
    let delivered_at: string | null = null;
    let read_at: string | null = null;
    if (raw === "SERVER_ACK" || raw === "PENDING" || raw === "SENT") status = "sent";
    else if (raw === "DELIVERY_ACK" || raw === "DELIVERED") {
      status = "delivered";
      delivered_at = new Date().toISOString();
    } else if (raw === "READ" || raw === "PLAYED") {
      status = "read";
      read_at = new Date().toISOString();
    } else if (raw === "ERROR") status = "failed";
    if (!status) continue;

    const patch: { status: string; delivered_at?: string; read_at?: string } = { status };
    if (delivered_at) patch.delivered_at = delivered_at;
    if (read_at) patch.read_at = read_at;

    const { data: updated, error } = await admin
      .from("whatsapp_messages")
      .update(patch)
      .eq("shop_id", shopId)
      .eq("external_id", externalId)
      .select("id, conversation_id")
      .maybeSingle();
    if (error) {
      semGravar = true;
      continue;
    }

    await admin.from("whatsapp_message_logs").insert({
      shop_id: shopId,
      conversation_id: updated?.conversation_id ?? null,
      message_id: updated?.id ?? null,
      external_id: externalId,
      kind: "status_update",
      level: status === "failed" ? "error" : "info",
      source: "webhook",
      payload: { raw, mapped: status },
    });
  }
  if (semGravar) throw new Error("situacao_das_mensagens_nao_gravada");
}

/*
 * SEC-005 — código morto removido.
 *
 * Este arquivo definia `timingSafeEqualStr`, `verifyHmac` e `verifyEvolutionAuth`
 * que NUNCA eram chamados: a autenticação real do webhook acontece no handler
 * abaixo, comparando o segredo por loja (`shop_secrets.evolution_webhook_secret`)
 * com `crypto.timingSafeEqual`, e falhando fechado.
 *
 * O `verifyEvolutionAuth` morto era mais FRACO que o caminho real — aceitava
 * `apikey` vindo no CORPO da requisição. Mantê-lo por perto é um convite a alguém
 * "reativar a verificação" e enfraquecer o webhook sem perceber.
 *
 * HMAC reutilizável vive em src/lib/seguranca/assinatura.server.ts.
 */

export const Route = createFileRoute("/api/public/evolution-webhook/$instanceId")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const instanceId = params.instanceId;
        const ip = getClientIp(request);
        const rl = await checkRateLimit(`evolution:${instanceId}:${ip}`, 120, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);
        try {
          const raw = await readEvolutionWebhookBody(request);
          const payload = (raw ? (JSON.parse(raw) as EvolutionEvent) : {}) as EvolutionEvent;
          const admin = await getAdmin();

          // falha do banco nunca vira 401: a Evolution não reenvia o que foi recusado
          const { data: shop, error: semLoja } = await admin
            .from("shops")
            .select("id")
            .eq("whatsapp_instance_name", instanceId)
            .maybeSingle();
          if (semLoja) throw new Error("loja_do_webhook_nao_lida");
          const { instanciaDaLoja } = await import("@/lib/atendimento/instancia-da-loja.server");
          if (!shop || !instanciaDaLoja(shop.id, instanceId)) {
            logger.warn("[evolution-webhook] instância não autorizada");
            return new Response("Unauthorized", { status: 401 });
          }

          const { data: shopSecret, error: semSegredo } = await admin
            .from("shop_secrets")
            .select("evolution_webhook_secret")
            .eq("shop_id", (shop as { id: string }).id)
            .maybeSingle();
          if (semSegredo) throw new Error("segredo_do_webhook_nao_lido");

          // SECURITY: só o segredo POR LOJA é aceito — nada de cair no api key
          // global da Evolution, que quebraria o isolamento entre lojas.
          //
          // `authorization` entrou na lista porque é o que os dois emissores
          // deste repositório de fato mandam ao registrar o webhook
          // (`setWebhook(..., { Authorization: 'Bearer <segredo>' })`). Sem ele
          // a conta não fechava: TODA notificação legítima da Evolution caía no
          // 401 abaixo, e o WhatsApp não-oficial simplesmente não recebia nada.
          const cabecalhoBearer = request.headers.get("authorization");
          const doBearer = cabecalhoBearer?.startsWith("Bearer ")
            ? cabecalhoBearer.slice(7).trim()
            : null;
          const providedSecret =
            doBearer ??
            request.headers.get("x-evolution-signature") ??
            request.headers.get("x-signature") ??
            request.headers.get("apikey");

          const expectedSecret = (shopSecret as { evolution_webhook_secret?: string | null } | null)
            ?.evolution_webhook_secret;

          if (!expectedSecret || !providedSecret) {
            return new Response("Unauthorized", { status: 401 });
          }

          if (!iguaisEmTempoConstante(providedSecret, expectedSecret)) {
            // conta todas, anota só a primeira de cada hora: quem não tem o segredo não enche a tabela
            const recusas = await checkRateLimit(`evolution-segredo-errado:${shop.id}`, 1, 3600);
            if (recusas.allowed)
              await admin
                .from("whatsapp_message_logs")
                .insert({
                  shop_id: shop.id,
                  kind: "webhook:unauthorized",
                  level: "error",
                  source: "webhook",
                  payload: { reason: "invalid_secret", signature_header: "present" },
                })
                .then(
                  () => {},
                  () => {},
                );
            return new Response("Unauthorized", { status: 401 });
          }

          const event = (payload.event ?? "").toLowerCase().replace(/_/g, ".");
          const data = payload.data;

          await admin
            .from("whatsapp_message_logs")
            .insert({
              shop_id: shop.id,
              kind: "webhook:received",
              level: "info",
              source: "webhook",
              payload: {
                event: event || "unknown",
                instance: payload.instance ?? instanceId,
                message_count: countWebhookMessages(data),
              },
            })
            .then(
              () => {},
              () => {},
            );

          await admin
            .from("whatsapp_message_logs")
            .insert({
              shop_id: shop.id,
              kind: `webhook:${event || "unknown"}`,
              level: "info",
              source: "webhook",
              // só identificadores: o evento traz o texto, o telefone e o nome, e a cópia sobrevivia à anonimização (R64-C)
              payload: {
                event: event || "unknown",
                instance: instanceId,
                message_ids: idsDasMensagens(data),
                message_count: countWebhookMessages(data),
              },
            })
            .then(
              () => {},
              () => {},
            );

          if (event === "messages.upsert") {
            await admin
              .from("whatsapp_message_logs")
              .insert({
                shop_id: shop.id,
                kind: "processMessagesUpsert",
                level: "info",
                source: "webhook",
                payload: { message_count: countWebhookMessages(data), instance: instanceId },
              })
              .then(
                () => {},
                () => {},
              );
            await processMessagesUpsert(admin, shop.id, instanceId, data);
          } else if (event === "messages.update") await processMessagesUpdate(admin, shop.id, data);
          else if (event === "messages.delete") await processMessagesDelete(admin, shop.id, data);
          else if (event === "contacts.upsert") await processContactsUpsert(admin, shop.id, data);
          else if (event === "connection.update") await processConnectionUpdate(shop.id, data);
        } catch (e) {
          if (e instanceof EvolutionWebhookBodyTooLargeError) {
            return new Response("Payload Too Large", { status: 413 });
          }
          if (e instanceof SyntaxError || e instanceof InvalidEvolutionWebhookPayloadError) {
            return new Response("Bad Request", { status: 400 });
          }
          if (e instanceof ReenviarMaisTarde) {
            logger.warn("[evolution-webhook] apagamento antes da mensagem: aguardando o reenvio", {
              instanceId,
            });
            return new Response("Service Unavailable", { status: 503 });
          }
          const { reportError } = await import("@/lib/infra/observability.server");
          await reportError("evolution-webhook", e, { extra: { instanceId } });
          return new Response("Internal Server Error", { status: 500 });
        }
        return new Response("ok", { status: 200 });
      },
      GET: async ({ params }) => Response.json({ ok: true, instance: params.instanceId }),
    },
  },
});
