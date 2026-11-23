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
}

/**
 * Envia uma mensagem de texto simples via Meta Cloud API.
 */
export async function sendMetaText(input: MetaSendTextInput): Promise<MetaSendResult> {
  try {
    const url = `https://graph.facebook.com/v21.0/${input.phoneNumberId}/messages`;

    const response = await fetch(url, {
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
      };
    }

    return {
      sent: true,
      messageId: data.messages?.[0]?.id,
    };
  } catch (e) {
    return {
      sent: false,
      error: e instanceof Error ? e.message : String(e),
    };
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
