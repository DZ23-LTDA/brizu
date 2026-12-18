/**
 * §13 — Meta WhatsApp Cloud API webhook (hardened).
 *
 * Segurança:
 * - GET: challenge com META_VERIFY_TOKEN (comparação timing-safe);
 *   token ausente → 503 (fail-closed, sem fallback hardcoded).
 * - POST: X-Hub-Signature-256 = HMAC-SHA256(secret, RAW BODY) com
 *   comparação constant-time. Secret institucional (DZ23_META_APP_SECRET)
 *   ou app secret do tenant (BYOC em integration_providers, resolvido por
 *   phone_number_id). Nunca confiar em display_phone_number/shop_id/
 *   tenant_id do payload como autoridade: a autoridade é o banco.
 * - Sem candidato a secret → 401 signature_unverifiable (fail-closed).
 * - Anti-replay (janela de 10 min), dedup por message id
 *   (idempotency_keys) e rate limit por IP.
 * - Nunca logar secret nem payload completo.
 */
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { hmacSha256Hex } from "@/lib/seguranca/assinatura.server";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { decryptSecret, timingSafeEqualStr } from "@/lib/infra/secrets.server";
import { createFileRoute } from "@tanstack/react-router";

const REPLAY_WINDOW_SECONDS = 10 * 60;
export const META_WEBHOOK_MAX_BYTES = 1024 * 1024;

class MetaWebhookBodyTooLargeError extends Error {
  constructor() {
    super("Meta webhook body too large");
    this.name = "MetaWebhookBodyTooLargeError";
  }
}

async function readMetaWebhookBody(request: Request): Promise<string> {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > META_WEBHOOK_MAX_BYTES) {
    throw new MetaWebhookBodyTooLargeError();
  }
  if (!request.body) return "";

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > META_WEBHOOK_MAX_BYTES) {
      await reader.cancel();
      throw new MetaWebhookBodyTooLargeError();
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** Shape mínimo do envelope da Meta (somente campos usados aqui). */
interface MetaWebhookMessage {
  id?: string;
  from?: string;
  type?: string;
  timestamp?: string;
  text?: { body?: string };
}

interface MetaWebhookPayload {
  object?: string;
  entry?: Array<{
    changes?: Array<{
      field?: string;
      value?: {
        metadata?: { phone_number_id?: string; display_phone_number?: string };
        messages?: MetaWebhookMessage[];
        contacts?: Array<{ profile?: { name?: string } }>;
      };
    }>;
  }>;
}

interface MetaTenantRow {
  shop_id: string;
  config: Record<string, unknown> | null;
  credentials_enc: Record<string, string> | null;
  enabled: boolean;
}

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** HMAC-SHA256 sobre o RAW BODY com comparação constant-time. */
function verifyHmacSha256(rawBody: string, secret: string, signatureHeader: string): boolean {
  const expected = `sha256=${hmacSha256Hex(secret, rawBody)}`;
  return timingSafeEqualStr(expected, signatureHeader);
}

export const Route = createFileRoute("/api/public/meta-webhook")({
  server: {
    handlers: {
      // Verificação do Webhook (Challenge da Meta)
      GET: async ({ request }) => {
        const verifyToken = lerAmbiente("META_VERIFY_TOKEN");
        if (!verifyToken) {
          return json(503, { error: "verify_token_not_configured" });
        }
        const url = new URL(request.url);
        const mode = url.searchParams.get("hub.mode");
        const token = url.searchParams.get("hub.verify_token");
        const challenge = url.searchParams.get("hub.challenge");
        if (mode === "subscribe" && challenge && token && timingSafeEqualStr(token, verifyToken)) {
          return new Response(challenge, { status: 200 });
        }
        return json(403, { error: "forbidden" });
      },

      // Recebimento de Mensagens
      POST: async ({ request }) => {
        const ip = getClientIp(request);
        // The former duplicate calls incremented the same bucket twice, so
        // the effective allowance was 30 requests/minute. Keep that bound with
        // one atomic check and avoid an extra database RPC for every request.
        const rl = await checkRateLimit(`meta-webhook:${ip}`, 30, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        // SEC-003 (P0): antes desta correção o handler aceitava QUALQUER POST anônimo e
        // resolvia o tenant pelo `metadata.display_phone_number` do próprio corpo, gravando
        // com supabaseAdmin (bypassa RLS). Qualquer um injetava mensagens no inbox de
        // qualquer loja. Agora o corpo cru é verificado por HMAC-SHA256 com META_APP_SECRET.
        try {
          const rawBody = await readMetaWebhookBody(request);
          const signature = request.headers.get("x-hub-signature-256");
          if (!signature) {
            logger.warn("[meta-webhook] missing x-hub-signature-256", { ip });
            return json(401, { error: "missing_signature" });
          }

          let payload: MetaWebhookPayload;
          try {
            payload = JSON.parse(rawBody) as MetaWebhookPayload;
          } catch {
            return json(400, { error: "invalid_json" });
          }

          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

          // Tenant resolution segura: phone_number_id → integration_providers.
          // display_phone_number/shop_id/tenant_id do payload NUNCA são autoridade.
          const phoneNumberIds = new Set<string>();
          for (const entry of payload?.entry ?? []) {
            for (const change of entry?.changes ?? []) {
              const id = change?.value?.metadata?.phone_number_id;
              if (typeof id === "string" && id) phoneNumberIds.add(id);
            }
          }
          const phoneNumberId = [...phoneNumberIds][0];

          const candidates: string[] = [];
          // Dois nomes para o secret institucional: `.env.example` e a outra
          // linha de trabalho convergida usam META_APP_SECRET; esta usa
          // DZ23_META_APP_SECRET. Aceitar so um deixaria toda notificacao da
          // Meta em 401 numa implantacao ja configurada pelo template.
          const institucional =
            lerAmbiente("DZ23_META_APP_SECRET") || lerAmbiente("META_APP_SECRET");
          if (institucional) candidates.push(institucional);
          let tenant: MetaTenantRow | null = null;
          if (phoneNumberId) {
            const { data } = await supabaseAdmin
              .from("integration_providers")
              .select("shop_id, config, credentials_enc, enabled")
              .eq("kind", "whatsapp")
              .filter("config->>phone_number_id", "eq", phoneNumberId);
            for (const row of (data as MetaTenantRow[] | null) ?? []) {
              if (!row?.enabled) continue;
              if (!tenant) tenant = row;
              const appSecret = await decryptSecret(row.credentials_enc?.appSecret ?? null);
              if (appSecret) candidates.push(appSecret);
            }
          }

          if (candidates.length === 0) {
            logger.warn("[meta-webhook] signature_unverifiable: no secret configured", {
              phoneNumberId: phoneNumberId ?? null,
            });
            return json(401, { error: "signature_unverifiable" });
          }
          if (!candidates.some((secret) => verifyHmacSha256(rawBody, secret, signature))) {
            logger.warn("[meta-webhook] invalid_signature", {
              phoneNumberId: phoneNumberId ?? null,
              ip,
            });
            return json(401, { error: "invalid_signature" });
          }

          if (payload?.object !== "whatsapp_business_account") {
            return json(400, { error: "not_whatsapp_payload" });
          }

          const { processWhatsAppInbound } =
            await import("@/lib/atendimento/whatsapp-inbound.server");
          // 'to' vem do tenant resolvido no banco quando existe; o valor do
          // payload só é usado como fallback após assinatura válida.
          const tenantConfig = (tenant?.config ?? {}) as Record<string, unknown>;
          const resolvedTo =
            typeof tenantConfig.display_phone_number === "string"
              ? tenantConfig.display_phone_number
              : null;
          const nowSec = Math.floor(Date.now() / 1000);

          for (const entry of payload.entry ?? []) {
            for (const change of entry?.changes ?? []) {
              if (change?.field !== "messages") continue;
              const value = change.value;
              const fallbackTo =
                typeof value?.metadata?.display_phone_number === "string"
                  ? value.metadata.display_phone_number
                  : "";

              for (const message of value?.messages ?? []) {
                if (!message?.id || !message?.from) continue;

                // Anti-replay: mensagens fora da janela são descartadas.
                const ts = Number(message.timestamp);
                if (!Number.isFinite(ts) || nowSec - ts > REPLAY_WINDOW_SECONDS) {
                  logger.warn("[meta-webhook] stale message discarded (anti-replay)", {
                    messageId: message.id,
                  });
                  continue;
                }

                // Dedup idempotente por message id.
                const dedupKey = `meta-webhook:msg:${message.id}`;
                const { data: seen } = await supabaseAdmin
                  .from("idempotency_keys")
                  .select("key")
                  .eq("key", dedupKey)
                  .maybeSingle();
                if (seen) {
                  logger.info("[meta-webhook] duplicate message ignored", {
                    messageId: message.id,
                  });
                  continue;
                }

                if (message.type !== "text") continue;
                await processWhatsAppInbound({
                  from: message.from,
                  to: resolvedTo ?? fallbackTo,
                  body: message.text?.body ?? "",
                  external_id: message.id,
                  contact_name: value?.contacts?.[0]?.profile?.name ?? null,
                });
                await supabaseAdmin.from("idempotency_keys").insert({
                  key: dedupKey,
                  scope: "meta-webhook",
                  response_status: 200,
                  response_body: { ok: true },
                });
              }
            }
          }

          return json(200, { ok: true });
        } catch (e) {
          if (e instanceof MetaWebhookBodyTooLargeError) {
            return json(413, { error: "payload_too_large" });
          }
          logger.error("[meta-webhook] processing error", e);
          return json(500, { error: "internal_error" });
        }
      },
    },
  },
});
