/**
 * §13 — Meta WhatsApp Cloud API webhook (hardened).
 *
 * Segurança:
 * - GET: challenge com META_VERIFY_TOKEN (comparação timing-safe);
 *   token ausente → 503 (fail-closed, sem fallback hardcoded).
 * - POST: X-Hub-Signature-256 = HMAC-SHA256(secret, RAW BODY) com
 *   comparação constant-time. Secret institucional (DZ23_META_APP_SECRET)
 *   ou app secret da loja (BYOC em integration_providers, resolvido por
 *   phone_number_id) — este só vale para um corpo cujos phone_number_id são
 *   TODOS dessa loja. A loja de destino vai explícita ao processamento (nada
 *   de procurar pelo telefone). Nunca confiar em display_phone_number/shop_id/
 *   tenant_id do payload como autoridade: a autoridade é o banco.
 * - Sem candidato a secret → 401 (fail-closed), com a MESMA resposta da
 *   assinatura errada (um POST anônimo não descobre quais ids existem).
 * - phone_number_id declarado por mais de uma loja: ninguém recebe; com
 *   assinatura válida, 503 para a Meta reenviar depois da correção.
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
/**
 * Teto de phone_number_id distintos num corpo. O corpo ainda não está
 * autenticado quando a loja de cada id é buscada no banco: sem teto, um POST
 * anônimo de 1 MiB viraria milhares de consultas. Uma entrega real da Meta
 * traz os números de uma conta, poucos.
 */
export const META_WEBHOOK_MAX_PHONE_NUMBER_IDS = 10;
/** phone_number_id da Meta: identificador curto, sem espaço nem pontuação de filtro. */
const PHONE_NUMBER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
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
  /** B2 (20261124003122): quando a Meta confirmou que o número é desta loja; nulo = a confirmar */
  phone_ownership_verified_at: string | null;
}

/** A loja de um phone_number_id e todas as linhas habilitadas dela com esse id. */
interface MetaDestino {
  shopId: string;
  linhas: MetaTenantRow[];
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

          // Tenant: cada phone_number_id do corpo resolve UMA loja pelas linhas
          // habilitadas de integration_providers. Duas lojas declarando o mesmo
          // id (é texto que cada dona grava) é ambíguo: ninguém recebe (falha
          // fechada). display_phone_number/shop_id/tenant_id do payload NUNCA são
          // autoridade.
          const phoneNumberIds = new Set<string>();
          for (const entry of payload?.entry ?? []) {
            for (const change of entry?.changes ?? []) {
              // só as mudanças que o webhook processa contam
              if (change?.field !== "messages") continue;
              const id = change?.value?.metadata?.phone_number_id;
              if (typeof id === "string" && id) phoneNumberIds.add(id);
            }
          }
          // antes de qualquer consulta: teto e formato (corpo ainda não autenticado)
          if (phoneNumberIds.size > META_WEBHOOK_MAX_PHONE_NUMBER_IDS) {
            logger.warn("[meta-webhook] too many phone_number_id in one body", {
              total: phoneNumberIds.size,
              ip,
            });
            return json(400, { error: "too_many_phone_number_ids" });
          }
          if ([...phoneNumberIds].some((id) => !PHONE_NUMBER_ID_RE.test(id))) {
            return json(400, { error: "invalid_phone_number_id" });
          }
          /** null = nenhuma loja ou mais de uma (ambíguo): não recebe */
          const destinos = new Map<string, MetaDestino | null>();
          /** id ambíguo -> as linhas ligadas de todas as lojas que o declaram */
          const ambiguos = new Map<string, MetaTenantRow[]>();
          for (const id of phoneNumberIds) {
            const { data, error } = await supabaseAdmin
              .from("integration_providers")
              .select("shop_id, config, credentials_enc, enabled, phone_ownership_verified_at")
              .eq("kind", "whatsapp")
              .filter("config->>phone_number_id", "eq", id);
            if (error) {
              logger.error("[meta-webhook] tenant lookup failed", undefined, {
                extra: { codigo: error.code ?? "desconhecido" },
              });
              // a Meta reenvia: nada foi processado
              return json(503, { error: "tenant_lookup_failed" });
            }
            const todas = (data as MetaTenantRow[] | null) ?? [];
            // Ambiguidade conta TODA loja que declara o id, ligada ou não: se a
            // dona legítima desligar a dela, a mensagem não pode cair na outra.
            const lojas = new Set(todas.map((r) => r.shop_id));
            if (lojas.size > 1) {
              ambiguos.set(
                id,
                todas.filter((r) => r?.enabled),
              );
              logger.warn("[meta-webhook] phone_number_id declarado por mais de uma loja", {
                phoneNumberId: id,
                lojas: lojas.size,
              });
            }
            // B2: só recebe (e só autentica com o appSecret dela) a linha ligada cuja posse do
            // número a Meta confirmou. A linha "a confirmar" não recebe até a dona salvar de novo.
            const ligadas = todas.filter((r) => r?.enabled);
            const linhas = ligadas.filter((r) => Boolean(r.phone_ownership_verified_at));
            if (lojas.size === 1 && ligadas.length > 0 && linhas.length === 0) {
              logger.warn("[meta-webhook] phone_number_id com posse a confirmar: não entrega", {
                phoneNumberId: id,
              });
            }
            destinos.set(
              id,
              lojas.size === 1 && linhas.length > 0 ? { shopId: linhas[0]!.shop_id, linhas } : null,
            );
          }

          // Assinatura. Dois modelos convivem:
          //  - app da plataforma: o segredo institucional (só a Meta assina com
          //    ele), e então cada phone_number_id do corpo é autoridade;
          //  - app da própria loja: o appSecret DAQUELA loja, e só para um corpo
          //    que é TODO dela (todo phone_number_id resolve a mesma loja). O
          //    segredo da loja A nunca autentica um corpo que aponta para a B.
          // Dois nomes para o secret institucional: `.env.example` e a outra
          // linha de trabalho convergida usam META_APP_SECRET; esta usa
          // DZ23_META_APP_SECRET. Aceitar so um deixaria toda notificacao da
          // Meta em 401 numa implantacao ja configurada pelo template.
          const institucional =
            lerAmbiente("DZ23_META_APP_SECRET") || lerAmbiente("META_APP_SECRET");
          const assinadoPelaPlataforma = institucional
            ? verifyHmacSha256(rawBody, institucional, signature)
            : false;
          // Corpo todo de uma loja: os ids RESOLVIDOS apontam todos a mesma loja
          // e nenhum é ambíguo. Um id sem destino (nunca cadastrado ou com a
          // linha desligada) não recebe nada no laço abaixo, como no app da
          // plataforma, e não derruba as mensagens dos números da loja que vêm
          // no mesmo POST. Id ambíguo segue barrando: ele tem o 503 próprio.
          const resolvidos = [...destinos.values()].filter((d): d is MetaDestino => d !== null);
          const lojasDoCorpo = new Set(resolvidos.map((d) => d.shopId));
          // as linhas de TODOS os ids dela (cada número pode ter o appSecret na
          // própria linha)
          const linhasDaLojaUnica =
            ambiguos.size === 0 && lojasDoCorpo.size === 1
              ? resolvidos.flatMap((d) => d.linhas)
              : [];
          let temSegredoDaLoja = false;
          let assinadoPelaLoja = false;
          for (const row of linhasDaLojaUnica) {
            const appSecret = await decryptSecret(row.credentials_enc?.appSecret ?? null);
            if (!appSecret) continue;
            temSegredoDaLoja = true;
            // todas conferidas (sem atalho), cada uma em tempo constante
            if (verifyHmacSha256(rawBody, appSecret, signature)) assinadoPelaLoja = true;
          }

          if (!assinadoPelaPlataforma && !assinadoPelaLoja && ambiguos.size > 0) {
            // App da própria loja com id ambíguo: se o corpo foi assinado por uma
            // das lojas que o declaram, a entrega é legítima mas ninguém recebe
            // (não se escolhe loja). 503 deixa a Meta reenviar depois da correção.
            let assinadoPorQuemDeclara = false;
            for (const row of [...ambiguos.values()].flat()) {
              const appSecret = await decryptSecret(row.credentials_enc?.appSecret ?? null);
              if (appSecret && verifyHmacSha256(rawBody, appSecret, signature)) {
                assinadoPorQuemDeclara = true;
              }
            }
            if (assinadoPorQuemDeclara) return json(503, { error: "retry_later" });
          }
          if (!institucional && !temSegredoDaLoja) {
            logger.warn("[meta-webhook] signature_unverifiable: no secret configured", {
              phoneNumberId: [...phoneNumberIds][0] ?? null,
            });
            // a mesma resposta da assinatura errada: um POST anônimo não
            // descobre quais phone_number_id existem (a diferença fica no log)
            return json(401, { error: "invalid_signature" });
          }
          if (!assinadoPelaPlataforma && !assinadoPelaLoja) {
            logger.warn("[meta-webhook] invalid_signature", {
              phoneNumberId: [...phoneNumberIds][0] ?? null,
              ip,
            });
            return json(401, { error: "invalid_signature" });
          }

          if (payload?.object !== "whatsapp_business_account") {
            return json(400, { error: "not_whatsapp_payload" });
          }

          const { processWhatsAppInbound } =
            await import("@/lib/atendimento/whatsapp-inbound.server");
          const nowSec = Math.floor(Date.now() / 1000);
          // alguma mensagem não foi gravada (falha do processamento ou id
          // ambíguo): responde 503 no fim para a Meta reenviar; as já gravadas
          // têm a chave de idempotência e não se repetem
          let reenviar = false;

          for (const entry of payload.entry ?? []) {
            for (const change of entry?.changes ?? []) {
              if (change?.field !== "messages") continue;
              const value = change.value;
              // a loja de destino é a do phone_number_id DESTA mudança, resolvida
              // no banco; sem loja única, a mensagem não entra em atendimento nenhum
              const id = value?.metadata?.phone_number_id;
              const destino = typeof id === "string" ? destinos.get(id) : undefined;
              if (!destino) {
                // ambíguo se corrige na configuração: a Meta reenvia depois
                if (typeof id === "string" && ambiguos.has(id) && value?.messages?.length) {
                  reenviar = true;
                }
                if (value?.messages?.length) {
                  logger.warn("[meta-webhook] message without a single tenant discarded", {
                    phoneNumberId: typeof id === "string" ? id : null,
                  });
                }
                continue;
              }
              const configDaLoja = (destino.linhas[0]!.config ?? {}) as Record<string, unknown>;
              const numeroDaLoja =
                typeof configDaLoja.display_phone_number === "string"
                  ? configDaLoja.display_phone_number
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
                const processado = await processWhatsAppInbound({
                  shop_id: destino.shopId,
                  from: message.from,
                  to: numeroDaLoja,
                  body: message.text?.body ?? "",
                  external_id: message.id,
                  contact_name: value?.contacts?.[0]?.profile?.name ?? null,
                });
                if (!processado?.ok) {
                  // sem a chave: a reentrega da Meta tenta de novo
                  logger.warn("[meta-webhook] message not stored; asking Meta to retry", {
                    messageId: message.id,
                  });
                  reenviar = true;
                  continue;
                }
                await supabaseAdmin.from("idempotency_keys").insert({
                  key: dedupKey,
                  scope: "meta-webhook",
                  response_status: 200,
                  response_body: { ok: true },
                });
              }
            }
          }

          if (reenviar) return json(503, { error: "retry_later" });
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
