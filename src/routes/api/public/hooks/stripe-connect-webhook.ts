/**
 * Webhook Stripe Connect (§3/§4) — eventos de connected account por tenant.
 *
 * Endpoint público: POST /api/public/hooks/stripe-connect-webhook
 *
 * Hardening Quest:
 * - Fail-closed: 503 se STRIPE_CONNECT_WEBHOOK_SECRET ausente.
 * - Assinatura stripe-signature (HMAC-SHA256 de `${t}.${body}`, janela 300s).
 * - Rate limit por IP, dedup por event id e auditoria de rejeições.
 * - O backend é a ÚNICA autoridade do status da connected account: o browser
 *   nunca muda stripe_status (§4/§5).
 */
import { timingSafeEqual } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/logger";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

// Schema pós-215 (migration 216) ainda não está nos tipos gerados do Supabase.

import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/rate-limit.server";

const SIGNATURE_WINDOW_SECONDS = 300;

type StripeConnectEvent = {
  id: string;
  type: string;
  data?: { object?: Record<string, unknown> };
};

async function verifyConnectSignature(
  req: Request,
  rawBody: string,
  secret: string,
): Promise<boolean> {
  const header = req.headers.get("stripe-signature");
  if (!header) return false;

  let t: string | null = null;
  let v1: string | null = null;
  for (const part of header.split(",")) {
    const [k, val] = part.split("=", 2);
    if (k === "t") t = val ?? null;
    if (k === "v1") v1 = val ?? null;
  }
  if (!t || !v1) return false;

  const age = Math.abs(Date.now() / 1000 - Number(t));
  if (!Number.isFinite(age) || age > SIGNATURE_WINDOW_SECONDS) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${rawBody}`));
  const hex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  // Constant-time compare: `hex === v1` short-circuits on the first differing
  // character and leaks the expected digest through response timing.
  const expectedBuf = Buffer.from(hex, "hex");
  const receivedBuf = Buffer.from(v1, "hex");
  if (receivedBuf.length !== expectedBuf.length || receivedBuf.length === 0) return false;
  return timingSafeEqual(receivedBuf, expectedBuf);
}

export const Route = createFileRoute("/api/public/hooks/stripe-connect-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ip = getClientIp(request);
        const rl = await checkRateLimit(`stripe-connect-webhook:${ip}`, 120, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        // Fail-closed: sem secret não há como autenticar — nunca aceitar.
        const secret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET?.trim();
        if (!secret) {
          logger.warn("[stripe-connect-webhook] called but secret not configured", { ip });
          return new Response("Webhook secret not configured", { status: 503 });
        }

        const rawBody = await request.text();
        const valid = await verifyConnectSignature(request, rawBody, secret);
        if (!valid) {
          logger.warn("[stripe-connect-webhook] invalid signature", { ip });
          return new Response("Invalid signature", { status: 400 });
        }

        let event: StripeConnectEvent;
        try {
          event = JSON.parse(rawBody) as StripeConnectEvent;
        } catch {
          return new Response("Invalid JSON", { status: 400 });
        }
        if (!event?.id || !event?.type) {
          return new Response("Missing event identifier", { status: 400 });
        }

        // Dedup idempotente por event id (replay-safe).
        const dedupKey = `stripe-connect-webhook:${event.id}`;
        const { data: seen } = await supabaseAdmin
          .from("idempotency_keys")
          .select("key")
          .eq("key", dedupKey)
          .maybeSingle();
        if (seen) return new Response("OK", { status: 200 });
        const claim = await supabaseAdmin.from("idempotency_keys").insert({
          key: dedupKey,
          scope: "stripe-connect-webhook",
          response_status: 200,
          response_body: { ok: true },
        });
        // Conflito aqui é corrida com outra entrega do MESMO evento, e é
        // benigno: os handlers são idempotentes. Outro erro significa que o
        // dedup não está protegendo nada.
        if (claim.error) {
          logger.warn("[stripe-connect-webhook] claim de dedup não gravado", {
            eventId: event.id,
            erro: claim.error.message,
          });
        }

        // §30: evento raw do provider fica em camada própria auditável
        // (payment_provider_events) — nunca misturar com o ledger financeiro.
        const audit = await supabaseAdmin.from("payment_provider_events").insert({
          provider: "stripe_connect",
          event_id: event.id,
          event_type: event.type,
          raw_payload: event as never,
        });
        // A UNIQUE(provider,event_id) faz este insert conflitar num retry
        // legítimo — o markEvent abaixo atualiza a linha existente.
        if (audit.error) {
          logger.warn("[stripe-connect-webhook] auditoria do evento não gravada", {
            eventId: event.id,
            erro: audit.error.message,
          });
        }
        const markEvent = async (status: "processed" | "failed", errorText?: string) => {
          const { error } = await supabaseAdmin
            .from("payment_provider_events")
            .update({
              processed_at: new Date().toISOString(),
              processing_status: status,
              processing_error: errorText ?? null,
            })
            .eq("provider", "stripe_connect")
            .eq("event_id", event.id);
          // Trilha de auditoria: não bloqueia o evento, mas um buraco aqui
          // esconde justamente os eventos que falharam.
          if (error) {
            logger.warn("[stripe-connect-webhook] auditoria não marcada", {
              eventId: event.id,
              status,
              erro: error.message,
            });
          }
        };

        if (event.type === "account.updated") {
          const account = event.data?.object as { id?: string } & Record<string, unknown>;
          try {
            if (account?.id) {
              const payments = await import("@/lib/quest/payments.server");
              await payments.applyStripeAccountUpdate(account.id, {
                charges_enabled: Boolean(account.charges_enabled),
                payouts_enabled: Boolean(account.payouts_enabled),
                details_submitted: Boolean(account.details_submitted),
                requirements:
                  (account.requirements as Parameters<
                    typeof payments.mapStripeAccountStatus
                  >[0]["requirements"]) ?? null,
                disabled: Boolean(account.disabled),
              });
            }
            await markEvent("processed");
          } catch (e) {
            logger.error("[stripe-connect-webhook] apply failed", e, { eventId: event.id });
            await markEvent("failed", (e as Error).message);
            // Devolve o claim de idempotência: sem isto, a retentativa da
            // Stripe — que este 500 pede — bate no `if (seen) return 200` lá
            // em cima e o evento morre sem nunca ter sido aplicado.
            // Devolve o claim: sem isto o retry da Stripe bate no dedup e o
            // evento morre sem NUNCA ter sido aplicado. Se a PRÓPRIA devolução
            // falhar, o evento está perdido de fato — tem que gritar.
            const released = await supabaseAdmin
              .from("idempotency_keys")
              .delete()
              .eq("key", dedupKey);
            if (released.error) {
              logger.error(
                "[stripe-connect-webhook] CLAIM NAO DEVOLVIDO — evento perdido, exige reenvio manual",
                released.error,
                { eventId: event.id, eventType: event.type },
              );
            }
            return new Response("Processing failed", { status: 500 });
          }
          return new Response("OK", { status: 200 });
        }

        // Demais eventos: reconhecidos e ignorados (200 evita retry em loop).
        await markEvent("processed");
        logger.info("[stripe-connect-webhook] ignored event type", { type: event.type });
        return new Response("OK", { status: 200 });
      },
    },
  },
});
