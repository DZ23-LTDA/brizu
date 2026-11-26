/**
 * Webhook Woovi/OpenPix (§16) — hardening Quest:
 * - Autenticação por Bearer WOOVI_WEBHOOK_AUTHORIZATION (timing-safe).
 * - Rate limit, dedup por (charge, status) e audit de rejeições.
 * - Status de cobrança PIX só muda por aqui ou pela reconciliação — nunca
 *   pelo retorno do browser.
 */
import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/logger";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

// Schema pós-215 (migration 216) ainda não está nos tipos gerados do Supabase.

import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/rate-limit.server";
import { timingSafeEqualStr } from "@/lib/quest/secrets.server";

export const Route = createFileRoute("/api/public/hooks/woovi-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ip = getClientIp(request);
        const rl = await checkRateLimit(`woovi-webhook:${ip}`, 120, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        // §16: autenticação do webhook (anti-spoof).
        const expected = process.env.WOOVI_WEBHOOK_AUTHORIZATION?.trim();
        if (!expected) {
          return new Response("Webhook auth not configured", { status: 503 });
        }
        const auth = request.headers.get("authorization") ?? "";
        const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : auth.trim();
        if (!bearer || !timingSafeEqualStr(bearer, expected)) {
          logger.warn("[woovi-webhook] unauthorized call", { ip });
          return new Response("Unauthorized", { status: 401 });
        }

        let payload: unknown;
        try {
          payload = await request.json();
        } catch {
          return new Response("Invalid JSON", { status: 400 });
        }
        // Woovi envia { charge: {...} } ou a charge direta.
        const raw = payload as { charge?: Record<string, unknown> } & Record<string, unknown>;
        const charge = (raw.charge ?? raw) as {
          correlationID?: string;
          chargeID?: string;
          status?: string;
          paidAt?: string;
        };
        if ((raw as { evento?: string }).evento === "teste_webhook") {
          return new Response("OK", { status: 200 });
        }
        if (!charge.correlationID && !charge.chargeID) {
          return new Response("Missing charge identifier", { status: 400 });
        }

        // Dedup idempotente: mesma transição (charge, status) processada 1x.
        const dedupKey = `woovi-webhook:${charge.correlationID ?? charge.chargeID}:${charge.status ?? "unknown"}`;
        const { data: seen } = await supabaseAdmin
          .from("idempotency_keys")
          .select("key")
          .eq("key", dedupKey)
          .maybeSingle();
        if (seen) return new Response("OK", { status: 200 });
        const claim = await supabaseAdmin.from("idempotency_keys").insert({
          key: dedupKey,
          scope: "woovi-webhook",
          response_status: 200,
          response_body: { ok: true },
        });
        if (claim.error) {
          logger.warn("[woovi-webhook] claim de dedup não gravado", {
            dedupKey,
            erro: claim.error.message,
          });
        }

        // A CHAVE DE DEDUP JÁ FOI GRAVADA ACIMA — ela CLAIMA o trabalho, e por
        // isso tudo daqui para baixo precisa desfazer o claim se falhar.
        //
        // Sem isto: `applyWooviWebhook` lança, o handler devolve 500, a Woovi
        // retenta, e o retry bate no `if (seen) return 200` lá em cima. O
        // pagamento NUNCA é aplicado, e o cliente pagou. A reconciliação de
        // `billing.server.ts` mitiga (varre `pending` das últimas 72h), mas
        // mitigar não é corrigir: fora dessa janela o PIX se perde em silêncio.
        try {
          // §30: evento raw do provider em camada própria (auditável/dedup),
          // separada do ledger financeiro.
          const eventRef = `${charge.chargeID ?? charge.correlationID}:${charge.status ?? "unknown"}`;
          const audit = await supabaseAdmin.from("payment_provider_events").insert({
            provider: "woovi",
            event_id: eventRef,
            event_type: charge.status ?? null,
            raw_payload: payload as never,
          });

          const billing = await import("@/lib/quest/billing.server");
          const result = await billing.applyWooviWebhook({
            correlationID: charge.correlationID,
            chargeID: charge.chargeID,
            status: charge.status,
            paidAt: typeof charge.paidAt === "string" ? charge.paidAt : undefined,
          });
          const { error: auditErr } = await supabaseAdmin
            .from("payment_provider_events")
            .update({
              processed_at: new Date().toISOString(),
              processing_status: result.applied ? "processed" : "skipped",
              processing_error: result.applied ? null : (result.reason ?? null),
            })
            .eq("provider", "woovi")
            .eq("event_id", eventRef);
          if (auditErr) {
            logger.warn("[woovi-webhook] auditoria não marcada", {
              eventRef,
              erro: auditErr.message,
            });
          }
          if (!result.applied) {
            logger.warn("[woovi-webhook] update skipped", {
              reason: result.reason,
              correlationID: charge.correlationID ?? null,
            });
          }
        } catch (erro) {
          // Devolve o claim para que a retentativa do provedor possa reprocessar.
          // Se a PRÓPRIA devolução falhar, o pagamento está perdido de fato: o
          // retry bate no dedup e nunca é aplicado. Tem que gritar.
          const released = await supabaseAdmin
            .from("idempotency_keys")
            .delete()
            .eq("key", dedupKey);
          if (released.error) {
            logger.error(
              "[woovi-webhook] CLAIM NAO DEVOLVIDO — pagamento Pix perdido, exige reenvio manual",
              released.error,
              { dedupKey },
            );
          }
          logger.error("[woovi-webhook] falhou ao aplicar; dedup liberado para retry", {
            correlationID: charge.correlationID ?? null,
            erro: erro instanceof Error ? erro.message : String(erro),
          });
          return new Response("Retry", { status: 500 });
        }

        return new Response("OK", { status: 200 });
      },
    },
  },
});
