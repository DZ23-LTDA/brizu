// SERVER-ONLY. Meta Cloud API client for DZ23 Barber.

interface MetaSendTextInput {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  text: string;
}

interface MetaSendResult {
  sent: boolean;
  messageId?: string;
  error?: string;
  /**
   * true = o desfecho é desconhecido (rede caiu, resposta ilegível ou erro 5xx
   * da Meta): a mensagem PODE ter saído. false/ausente com `sent: false` = a
   * Meta recusou (4xx): nada saiu.
   */
  incerto?: boolean;
  /** Limite de envio da Meta (429 ou o código dela); nada saiu, dá para tentar mais tarde. */
  limite?: boolean;
  /** Recusa que se repetiria no mesmo pedido. Sem ela, vale tentar de novo mais tarde. */
  recusa?: "janela" | "token" | "numero" | "pedido";
}

/**
 * Códigos de erro da Meta, conferidos em 26/12/2026 na documentação oficial
 * (developers.facebook.com, WhatsApp Business Platform, Error codes).
 */
const META_LIMITES = new Set([4, 80007, 130429, 131048, 131056]);
const META_RECUSAS = new Map<unknown, NonNullable<MetaSendResult["recusa"]>>([
  [131047, "janela"], // mais de 24 horas desde a última mensagem do cliente
  [0, "token"],
  [190, "token"], // token vencido ou inválido
  [10, "token"],
  [131005, "token"], // o token não tem a permissão de enviar
  [131021, "numero"], // o destinatário é o próprio número
  [131026, "numero"], // não entregável: o número não recebe pelo WhatsApp
  [100, "pedido"],
  [131008, "pedido"], // falta um parâmetro
  [131009, "pedido"], // parâmetro com valor inválido
]);

/**
 * Envia uma mensagem de texto simples via Meta Cloud API.
 */
/** Limite do POST: bem abaixo dos 10 min da trava do hub; estouro = incerto. */
const META_TEMPO_LIMITE_MS = 30_000;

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
      // 5xx e 408 (tempo esgotado no caminho): o pedido pode ter sido processado
      if (response.status >= 500 || response.status === 408)
        return {
          sent: false,
          error: data.error?.message || response.statusText,
          incerto: true,
          limite: false,
        };
      const codigo = data.error?.code;
      return {
        sent: false,
        error: data.error?.message || response.statusText,
        incerto: false,
        limite: response.status === 429 || META_LIMITES.has(codigo),
        recusa: META_RECUSAS.get(codigo) ?? (response.status === 401 ? "token" : undefined),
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
