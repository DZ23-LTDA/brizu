// SERVER-ONLY. Unified WhatsApp Hub for DZ23 Barber.
// Routes messages to Meta Cloud API or Evolution API based on shop configuration.
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";
import type { FinalidadeDoEnvio } from "./finalidade-do-envio";
import { logger } from "@/lib/infra/logger";

interface SendTextInput {
  to: string; // E.164
  text: string;
  externalId?: string;
  /** The outbox owns retry scheduling; zero disables nested transport retries. */
  deliveryRetries?: number;
  /**
   * OBRIGATÓRIA, sem valor padrão (F27-10): oferta só sai com o aceite vigente,
   * pedido de avaliação não vai a quem pediu para sair.
   */
  finalidade: FinalidadeDoEnvio;
  /**
   * OBRIGATÓRIO. Era opcional, e quando faltava a resolução caía em
   * `.eq("whatsapp_status", "connected").limit(1)` — ou seja, a mensagem saía
   * pela PRIMEIRA loja conectada que o banco devolvesse. Cinco chamadores
   * omitiam, todos com a loja em escopo: resposta de conversa, lista de espera,
   * cobrança de no-show, campanha da Sofia e pedido de avaliação. Cliente de
   * uma barbearia podia receber mensagem pelo número de outra.
   */
  shopId: string;
}

interface SendTemplateInput {
  to: string;
  template: string;
  variables?: Record<string, string>;
  externalId?: string;
  /** OBRIGATÓRIO pelo mesmo motivo do SendTextInput. */
  shopId: string;
  /** OBRIGATÓRIA, sem valor padrão (F27-10). */
  finalidade: FinalidadeDoEnvio;
}

interface SendResult {
  id?: string;
  status?: string;
}

/**
 * Trava durável do envio por (loja, externalId) — migração 20261124001900.
 * `reservado`: esta chamada pode enviar; `enviado`: já saiu (replay com o id
 * do provedor); `em_andamento`: outra chamada tem a reserva (há menos de 10
 * min) ou um envio anterior teve desfecho incerto — não se envia de novo.
 * Reserva sem desfecho há 10 min (processo caiu) vence e pode ser retomada.
 */
type Reserva =
  | { situacao: "reservado"; tentativa: number }
  | { situacao: "enviado"; providerMessageId: string }
  | { situacao: "em_andamento" };

type RpcSolto = (
  fn: string,
  args: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: { message: string } | null }>;

/**
 * Exceção vira erro: depois do POST, uma exceção solta pareceria falha comum, e na última
 * tentativa a equipe leria "não saiu" de uma mensagem que pode ter saído.
 */
async function rpcDoHub(fn: string, args: Record<string, unknown>) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  try {
    return await (supabaseAdmin.rpc as unknown as RpcSolto).call(supabaseAdmin, fn, args);
  } catch {
    return { data: null, error: { message: "excecao_na_trava" } };
  }
}

async function reservarEnvio(shopId: string, externalId: string): Promise<Reserva> {
  const { data, error } = await rpcDoHub("brizu_whatsapp_reservar_envio", {
    _shop_id: shopId,
    _external_id: externalId,
  });
  // sem a reserva confirmada, nada é enviado (falha fechada; nada saiu)
  if (error) throw new Error("whatsapp_envio_reserva_falhou");
  const linha = (Array.isArray(data) ? data[0] : data) as
    | { situacao?: string; provider_message_id?: string | null; tentativa?: number | null }
    | null
    | undefined;
  if (linha?.situacao === "reservado" && typeof linha.tentativa === "number") {
    return { situacao: "reservado", tentativa: linha.tentativa };
  }
  if (linha?.situacao === "enviado" && linha.provider_message_id) {
    return { situacao: "enviado", providerMessageId: linha.provider_message_id };
  }
  if (linha?.situacao === "em_andamento") return { situacao: "em_andamento" };
  throw new Error("whatsapp_envio_reserva_falhou");
}

/** Desfecho INCERTO (pode ter saído): a chave vira 'incerto', que nunca vence
 * nem reenvia sozinha. Se nem isso gravar, a reserva fica 'reservado'. */
async function marcarIncerto(shopId: string, externalId: string, motivo: string): Promise<void> {
  const { error } = await rpcDoHub("brizu_whatsapp_marcar_incerto", {
    _shop_id: shopId,
    _external_id: externalId,
    _motivo: motivo,
  });
  if (error) {
    const { logger } = await import("@/lib/infra/logger");
    logger.error("[whatsapp-hub] desfecho incerto não registrado na trava", {
      shopId,
      externalId,
    });
  }
}

/** Confirma o envio na trava. Falha aqui não vira reenvio: a chave é marcada
 * como incerta (nunca vence) e o resultado volta como enviado. */
async function concluirEnvio(shopId: string, externalId: string, id: string): Promise<void> {
  const args = { _shop_id: shopId, _external_id: externalId, _provider_message_id: id };
  let { error } = await rpcDoHub("brizu_whatsapp_concluir_envio", args);
  // queda passageira do banco: tenta gravar o recibo mais uma vez
  if (error) ({ error } = await rpcDoHub("brizu_whatsapp_concluir_envio", args));
  if (error) {
    const { logger } = await import("@/lib/infra/logger");
    logger.error("[whatsapp-hub] envio feito, mas a trava não registrou o recibo", {
      shopId,
      externalId,
    });
    await marcarIncerto(shopId, externalId, "recibo_nao_registrado");
  }
}

/** Falha DEFINITIVA (nada saiu): libera a chave para uma nova tentativa. */
async function liberarEnvio(shopId: string, externalId: string, motivo: string): Promise<void> {
  const { error } = await rpcDoHub("brizu_whatsapp_liberar_envio", {
    _shop_id: shopId,
    _external_id: externalId,
    _motivo: motivo,
  });
  if (error) {
    // sem liberar, a chave fica reservada: o pior caso é não reenviar (seguro)
    const { logger } = await import("@/lib/infra/logger");
    logger.error("[whatsapp-hub] falha definitiva, mas a trava não foi liberada", {
      shopId,
      externalId,
    });
  }
}

/**
 * Motivos da Evolution que acontecem ANTES do POST (nada saiu). Só eles e a
 * recusa certa do POST (envio_recusado com o motivo) liberam a chave. Qualquer
 * outro (send_error, motivo novo) é incerto.
 */
const EVOLUTION_NADA_SAIU = new Set([
  "provider_not_configured",
  "status_check_failed",
  "shop_not_found",
  "no_instance",
  "provider_unreachable",
  "not_connected",
  // o portão recusou antes do POST
  "envio_bloqueado",
  "numero_saiu_da_conta",
  "portao_indisponivel",
]);
/**
 * O erro de um envio que certamente não saiu, ou null se pode ter saído. A recusa
 * definitiva do POST tem código próprio, que não é tentado de novo (erro-permanente.ts);
 * o que falhou antes do POST e a recusa passageira voltam à fila.
 */
function erroSeNadaSaiu(r: { skipped?: string; recusa?: string }): string | null {
  const { skipped, recusa } = r;
  if (!skipped) return null;
  if (skipped === "envio_recusado") {
    if (!recusa) return null;
    return recusa === "passageiro"
      ? "whatsapp_evolution_delivery_failed:passageiro"
      : `whatsapp_evolution_recusou:${recusa}`;
  }
  return EVOLUTION_NADA_SAIU.has(skipped) || skipped.startsWith("status_superseded:")
    ? `whatsapp_evolution_delivery_failed:${skipped}`
    : null;
}

/**
 * Logo ANTES do POST: a reserva passa a 'enviando' (nunca vence), com a
 * tentativa como cerca. false = a reserva venceu e outra chamada a retomou:
 * esta NÃO envia. Erro = ambíguo (a transição pode ter sido gravada): não
 * envia e NÃO libera; a chave fica incerta (nunca reenvia sozinha).
 */
async function iniciarEnvio(
  shopId: string,
  externalId: string,
  tentativa: number,
  deliveryRetries: number | undefined,
) {
  const { data, error } = await rpcDoHub("brizu_whatsapp_iniciar_envio", {
    _shop_id: shopId,
    _external_id: externalId,
    _tentativa: tentativa,
  });
  if (error) {
    await marcarIncerto(shopId, externalId, "whatsapp_envio_inicio_ambiguo");
    if (deliveryRetries === 0)
      throw new OutboxDeliveryUncertainError("whatsapp_envio_inicio_ambiguo");
    throw new Error("whatsapp_envio_inicio_ambiguo");
  }
  return data === true;
}

/** Resultado de envio já registrado (replay) ou recusa por envio em andamento. */
async function aplicarReserva(
  shopId: string,
  externalId: string | undefined,
  deliveryRetries: number | undefined,
): Promise<SendResult | null> {
  if (!externalId) return null;
  const reserva = await reservarEnvio(shopId, externalId);
  if (reserva.situacao === "enviado") return { id: reserva.providerMessageId, status: "sent" };
  // a cerca: só passa a 'enviando' quem ainda tem a reserva desta tentativa
  const emAndamento =
    reserva.situacao === "em_andamento" ||
    !(await iniciarEnvio(shopId, externalId, reserva.tentativa, deliveryRetries));
  if (emAndamento) {
    // não reenvia: quem tem a reserva (ou a reconciliação) dá o desfecho
    if (deliveryRetries === 0)
      throw new OutboxDeliveryUncertainError("whatsapp_envio_em_andamento");
    throw new Error("whatsapp_envio_em_andamento");
  }
  return null;
}

async function getProviderConfig(shopId: string, provider: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin
    .from("integration_providers")
    .select("*")
    .eq("shop_id", shopId)
    .eq("provider", provider)
    .eq("kind", "whatsapp")
    .maybeSingle();

  if (error || !data) return null;
  return data;
}

export async function sendText(input: SendTextInput): Promise<SendResult> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  // 1. Resolve a loja — SEMPRE por id. Nada de "qualquer uma conectada".
  if (!input.shopId) {
    throw new Error("whatsapp-hub.sendText: shopId é obrigatório");
  }
  // portão da finalidade (F27-10), antes de qualquer reserva ou envio
  const { exigirPortao } = await import("./portao-do-envio.server");
  await exigirPortao(input.shopId, input.finalidade, input.to);
  const { data: shop, error: shopError } = await supabaseAdmin
    .from("shops")
    .select("id, active_whatsapp_provider, whatsapp_status")
    .eq("id", input.shopId)
    .maybeSingle();

  if (shopError) throw new Error("whatsapp_shop_read_failed");
  if (!shop) throw new Error("whatsapp-hub.sendText: loja não encontrada ou sem WhatsApp");

  const provider = shop.active_whatsapp_provider || "evolution";
  // chave da trava durável (vazia = envio sem trava, como antes)
  const chave = input.externalId?.trim() || undefined;

  // 2. Route by provider
  if (provider === "meta") {
    const config = await getProviderConfig(shop.id, "cloud_api");
    if (!config || !config.enabled) throw new Error("Meta Cloud API não configurada ou desativada");

    const metaConfig = config.config as { phone_number_id: string };
    // o token cifrado (credentials_enc, como os dois caminhos de salvar gravam desde o B2); o texto
    // puro de secret_refs só vale para a linha antiga, sem envelope, até a dona salvar de novo.
    // Envelope que não decifra não cai no legado (a mesma regra do salvar e da prova em lote).
    const { decryptSecret } = await import("@/lib/infra/secrets.server");
    const envelope = (config.credentials_enc as { accessToken?: unknown } | null)?.accessToken;
    const accessToken =
      typeof envelope === "string"
        ? await decryptSecret(envelope).catch(() => null)
        : (config.secret_refs as { access_token?: string } | null)?.access_token;
    if (!accessToken && typeof envelope === "string") {
      // há token salvo, mas a chave de segredos não o abre (rotação ou perda): não é "sem configuração"
      logger.error("[whatsapp-meta] token salvo não decifra", { shopId: shop.id });
      throw new Error(
        "O token da Meta salvo não pôde ser lido. A dona precisa salvar as credenciais da Meta de novo.",
      );
    }
    if (!accessToken) throw new Error("Meta Cloud API não configurada ou desativada");

    // reserva a chave logo antes do POST (replay ou "em andamento" param aqui)
    const ja = await aplicarReserva(shop.id, chave, input.deliveryRetries);
    if (ja) return ja;

    const { sendMetaText } = await import("./meta-whatsapp.server");
    const r = await sendMetaText({
      phoneNumberId: metaConfig.phone_number_id,
      accessToken,
      to: input.to,
      text: input.text,
    });

    if (!r.sent) {
      // recusa da Meta (4xx): nada saiu, a chave é liberada. Desfecho incerto:
      // a reserva fica, para nunca reenviar algo que pode ter saído.
      if (r.incerto) {
        if (chave) await marcarIncerto(shop.id, chave, "whatsapp_meta_incerto");
        if (input.deliveryRetries === 0)
          throw new OutboxDeliveryUncertainError("whatsapp_meta_delivery_uncertain");
        throw new Error("whatsapp_meta_delivery_failed");
      }
      // recusa da Meta (4xx) ou limite (429): nada saiu; erro comum, inclusive
      // pelo outbox (a campanha devolve à fila e tenta de novo mais tarde)
      if (chave) {
        await liberarEnvio(
          shop.id,
          chave,
          r.limite ? "whatsapp_meta_limite" : "whatsapp_meta_recusou",
        );
      }
      throw new Error(
        r.limite ? "whatsapp_meta_limite" : `whatsapp_meta_delivery_failed:${r.recusa ?? "outra"}`,
      );
    }
    if (chave && r.messageId) await concluirEnvio(shop.id, chave, r.messageId);
    if (chave && !r.messageId) await marcarIncerto(shop.id, chave, "whatsapp_meta_sem_recibo");
    if (input.deliveryRetries === 0 && !r.messageId)
      throw new OutboxDeliveryUncertainError("whatsapp_meta_receipt_missing");
    return { id: r.messageId, status: "sent" };
  } else {
    // Default: Evolution
    const ja = await aplicarReserva(shop.id, chave, input.deliveryRetries);
    if (ja) return ja;

    const { sendTextForShop } = await import("./evolution.server");
    let r: Awaited<ReturnType<typeof sendTextForShop>>;
    try {
      r = await sendTextForShop(
        shop.id,
        input.to,
        input.text,
        // com a trava, nunca repetir o POST dentro da mesma chamada: um
        // timeout/5xx pode ter entregado e a repetição duplicaria
        chave
          ? { finalidade: input.finalidade, retries: 0 }
          : input.deliveryRetries === undefined
            ? { finalidade: input.finalidade }
            : { finalidade: input.finalidade, retries: input.deliveryRetries },
      );
    } catch {
      // exceção do adaptador: o POST pode ter saído; nunca reenviar
      r = { sent: false, skipped: "excecao_do_adaptador" };
    }
    if (!r.sent) {
      // send_error: a requisição pode ter saído (desfecho incerto): a reserva
      // fica. Sem provedor, sem instância ou recusada: nada saiu.
      const nadaSaiu = erroSeNadaSaiu(r);
      if (nadaSaiu) {
        if (chave) await liberarEnvio(shop.id, chave, `whatsapp_evolution_${r.skipped}`);
        throw new Error(nadaSaiu);
      }
      // send_error ou motivo desconhecido: pode ter saído
      if (chave)
        await marcarIncerto(shop.id, chave, `whatsapp_evolution_${r.skipped ?? "incerto"}`);
      if (input.deliveryRetries === 0) {
        throw new OutboxDeliveryUncertainError("whatsapp_evolution_delivery_uncertain");
      }
      throw new Error("whatsapp_evolution_delivery_failed");
    }
    if (chave && r.externalId) await concluirEnvio(shop.id, chave, r.externalId);
    if (chave && !r.externalId)
      await marcarIncerto(shop.id, chave, "whatsapp_evolution_sem_recibo");
    if (input.deliveryRetries === 0 && !r.externalId)
      throw new OutboxDeliveryUncertainError("whatsapp_evolution_receipt_missing");
    return { id: r.externalId, status: "sent" };
  }
}

type SendMediaInput = {
  to: string;
  shopId: string;
  /** Chave da trava durável: o event_id do outbox. Obrigatória (mídia nunca sai sem trava). */
  externalId: string;
  /** URL assinada de curta duração, gerada pelo worker na hora do envio. */
  url: string;
  /** OBRIGATÓRIA, sem valor padrão (F27-10). */
  finalidade: FinalidadeDoEnvio;
  midia:
    | { kind: "audio" }
    | {
        kind: "image" | "video" | "document";
        fileName: string;
        mimetype: string;
        caption?: string;
      };
};

/**
 * Mídia da fila de saída do atendimento (migração 20261124002410). Mesma trava
 * durável do texto: a chave é reservada antes do POST, um envio já feito
 * devolve o recibo gravado, e desfecho incerto (pode ter saído) marca a chave
 * como incerta, que NUNCA reenvia sozinha — duplicar mídia para o cliente é
 * pior que pedir conferência. A mídia sai sempre pela Evolution, como antes.
 */
export async function sendMedia(input: SendMediaInput): Promise<SendResult> {
  const chave = input.externalId?.trim();
  if (!input.shopId || !chave) {
    throw new Error("whatsapp-hub.sendMedia: shopId e externalId são obrigatórios");
  }
  // portão da finalidade (F27-10), antes da reserva
  const { exigirPortao } = await import("./portao-do-envio.server");
  await exigirPortao(input.shopId, input.finalidade, input.to);
  // sempre com a trava e sem repetição aninhada (o outbox agenda as tentativas)
  const ja = await aplicarReserva(input.shopId, chave, 0);
  if (ja) return ja;

  const { sendMediaForShopNaFila } = await import("./evolution.server");
  let r: Awaited<ReturnType<typeof sendMediaForShopNaFila>>;
  try {
    r = await sendMediaForShopNaFila(
      input.shopId,
      input.to,
      input.midia.kind === "audio"
        ? { kind: "audio", media: input.url, finalidade: input.finalidade }
        : { ...input.midia, media: input.url, finalidade: input.finalidade },
    );
  } catch {
    // exceção do adaptador: o POST pode ter saído; nunca reenviar
    r = { sent: false, skipped: "excecao_do_adaptador" };
  }
  if (!r.sent) {
    const nadaSaiu = erroSeNadaSaiu(r);
    if (nadaSaiu) {
      await liberarEnvio(input.shopId, chave, `whatsapp_evolution_${r.skipped}`);
      throw new Error(nadaSaiu);
    }
    await marcarIncerto(input.shopId, chave, `whatsapp_midia_${r.skipped ?? "incerto"}`);
    throw new OutboxDeliveryUncertainError("whatsapp_media_delivery_uncertain");
  }
  if (!r.externalId) {
    await marcarIncerto(input.shopId, chave, "whatsapp_midia_sem_recibo");
    throw new OutboxDeliveryUncertainError("whatsapp_media_receipt_missing");
  }
  await concluirEnvio(input.shopId, chave, r.externalId);
  return { id: r.externalId, status: "sent" };
}

function applyVariables(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? `{${k}}`);
}

export async function sendTemplate(input: SendTemplateInput): Promise<SendResult> {
  const text = applyVariables(input.template, input.variables ?? {});
  return sendText({
    to: input.to,
    text,
    externalId: input.externalId,
    shopId: input.shopId,
    finalidade: input.finalidade,
  });
}
