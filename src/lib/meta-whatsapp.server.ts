// SERVER-ONLY. Meta Cloud API client for DZ23 Barber.

export interface MetaSendTextInput {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  text: string;
}

export interface MetaSendResult {
  sent: boolean;
  messageId?: string;
  error?: string;
  /**
   * true = o desfecho é desconhecido (rede caiu, resposta ilegível ou erro 5xx
   * da Meta): a mensagem PODE ter saído. false/ausente com `sent: false` = a
   * Meta recusou (4xx): nada saiu.
   */
  incerto?: boolean;
  /** 429: limite de envio da Meta; nada saiu, dá para tentar mais tarde. */
  limite?: boolean;
}

/**
 * Envia uma mensagem de texto simples via Meta Cloud API.
 */
/** Limite do POST: bem abaixo dos 10 min da trava do hub; estouro = incerto. */
export const META_TEMPO_LIMITE_MS = 30_000;

export async function sendMetaText(input: MetaSendTextInput): Promise<MetaSendResult> {
  const abortar = new AbortController();
  const relogio = setTimeout(() => abortar.abort(), META_TEMPO_LIMITE_MS);
  try {
    const url = `https://graph.facebook.com/v21.0/${input.phoneNumberId}/messages`;

    const response = await fetch(url, {
      signal: abortar.signal,
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: input.to,
        type: "text",
        text: {
          preview_url: false,
          body: input.text,
        },
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      return {
        sent: false,
        error: data.error?.message || response.statusText,
        // 5xx e 408 (tempo esgotado no caminho): o pedido pode ter sido processado
        incerto: response.status >= 500 || response.status === 408,
        limite: response.status === 429,
      };
    }

    return {
      sent: true,
      messageId: data.messages?.[0]?.id,
    };
  } catch (e) {
    // a requisição pode ter chegado à Meta antes de a rede cair (ou do limite)
    return {
      sent: false,
      error: e instanceof Error ? e.message : String(e),
      incerto: true,
    };
  } finally {
    clearTimeout(relogio);
  }
}

/**
 * Verifica se o webhook da Meta é válido (Challenge).
 */
export function verifyMetaWebhook(query: URLSearchParams, verifyToken: string): string | null {
  const mode = query.get("hub.mode");
  const token = query.get("hub.verify_token");
  const challenge = query.get("hub.challenge");

  if (mode === "subscribe" && token === verifyToken) {
    return challenge;
  }
  return null;
}
