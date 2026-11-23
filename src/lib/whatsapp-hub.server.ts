// SERVER-ONLY. Unified WhatsApp Hub for DZ23 Barber.
// Routes messages to Meta Cloud API or Evolution API based on shop configuration.
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";

export interface SendTextInput {
  to: string; // E.164
  text: string;
  externalId?: string;
  /** The outbox owns retry scheduling; zero disables nested transport retries. */
  deliveryRetries?: number;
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

export interface SendTemplateInput {
  to: string;
  template: string;
  variables?: Record<string, string>;
  externalId?: string;
  /** OBRIGATÓRIO pelo mesmo motivo do SendTextInput. */
  shopId: string;
}

export interface SendResult {
  id?: string;
  status?: string;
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
  const { data: shop, error: shopError } = await supabaseAdmin
    .from("shops")
    .select("id, active_whatsapp_provider, whatsapp_status")
    .eq("id", input.shopId)
    .maybeSingle();

  if (shopError) throw new Error("whatsapp_shop_read_failed");
  if (!shop) throw new Error("whatsapp-hub.sendText: loja não encontrada ou sem WhatsApp");

  const provider = shop.active_whatsapp_provider || "evolution";

  // 2. Route by provider
  if (provider === "meta") {
    const config = await getProviderConfig(shop.id, "cloud_api");
    if (!config || !config.enabled) throw new Error("Meta Cloud API não configurada ou desativada");

    const metaConfig = config.config as { phone_number_id: string };
    const metaSecrets = config.secret_refs as { access_token: string };

    const { sendMetaText } = await import("./meta-whatsapp.server");
    const r = await sendMetaText({
      phoneNumberId: metaConfig.phone_number_id,
      accessToken: metaSecrets.access_token,
      to: input.to,
      text: input.text,
    });

    if (!r.sent) {
      if (input.deliveryRetries === 0)
        throw new OutboxDeliveryUncertainError("whatsapp_meta_delivery_uncertain");
      throw new Error("whatsapp_meta_delivery_failed");
    }
    if (input.deliveryRetries === 0 && !r.messageId)
      throw new OutboxDeliveryUncertainError("whatsapp_meta_receipt_missing");
    return { id: r.messageId, status: "sent" };
  } else {
    // Default: Evolution
    const { sendTextForShop } = await import("./evolution.server");
    const r = await sendTextForShop(
      shop.id,
      input.to,
      input.text,
      input.deliveryRetries === undefined ? {} : { retries: input.deliveryRetries },
    );
    if (!r.sent) {
      if (input.deliveryRetries === 0 && r.skipped === "send_error") {
        throw new OutboxDeliveryUncertainError("whatsapp_evolution_delivery_uncertain");
      }
      throw new Error("whatsapp_evolution_delivery_failed");
    }
    if (input.deliveryRetries === 0 && !r.externalId)
      throw new OutboxDeliveryUncertainError("whatsapp_evolution_receipt_missing");
    return { id: r.externalId, status: "sent" };
  }
}

function applyVariables(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? `{${k}}`);
}

export async function sendTemplate(input: SendTemplateInput): Promise<SendResult> {
  const text = applyVariables(input.template, input.variables ?? {});
  return sendText({ to: input.to, text, externalId: input.externalId, shopId: input.shopId });
}
