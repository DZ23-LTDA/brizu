/**
 * §6 — Google Calendar push webhook (hardened).
 *
 * Segurança:
 * - Autenticação por x-goog-channel-token comparado com
 *   GOOGLE_CALENDAR_WEBHOOK_SECRET (timing-safe). Secret ausente → 503
 *   (fail-closed); token ausente/forjado → 401.
 * - Associação resource/channel via professional_calendar_tokens
 *   (gcal_channel_id + gcal_resource_id) — ownership resolvida no banco.
 * - Canal desconhecido → 404 uniforme (sem detalhes que permitam
 *   enumeração).
 * - Idempotência/anti-dedup por x-goog-message-id (idempotency_keys).
 * - GOOGLE_BUSY_PRIVACY preservado: o reconcile (reconcileCalendarEvents)
 *   grava só o intervalo, com o título fixo "Indisponível — Agenda pessoal";
 *   nada do evento do Google (teste em tests/integration/google-sync.test.ts).
 */
import { logger } from "@/lib/infra/logger";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { reconcileCalendarEvents } from "@/lib/google/google-calendar.server";
import { timingSafeEqualStr } from "@/lib/infra/secrets.server";
import { createFileRoute } from "@tanstack/react-router";
import { channelTokenFor } from "@/lib/google/google-calendar-channel-token.server";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";

/**
 * Webhook de push do Google Calendar.
 *
 * Este handler autenticava apenas pela combinação (channel_id, resource_id)
 * encontrada no banco — nenhum segredo. O `timingSafeEqual` estava importado e
 * não era usado, sinal de uma verificação que ficou pela metade. Como o canal
 * era criado sem o campo `token`, o `X-Goog-Channel-Token` — o mecanismo oficial
 * do Google para isso — nunca existia. Quem obtivesse o par (por exemplo, o
 * profissional depois de sair da loja, já que `getCalendarSyncStatus` devolve o
 * `gcal_resource_id`) podia disparar `reconcileCalendarEvents` em laço, sem
 * limite, consumindo cota da API e forçando reescrita da agenda.
 *
 * Agora `watch` envia um token por canal derivado por HMAC, e ele é conferido em
 * tempo constante. Quando `GCAL_WEBHOOK_SECRET` não está configurado o token não
 * pode ser derivado; nesse caso o handler registra o aviso e mantém a
 * identificação anterior, mas o rate limit passa a valer em qualquer cenário —
 * a degradação é explícita, nunca silenciosa.
 */
export const Route = createFileRoute("/api/public/hooks/google-calendar-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ip = getClientIp(request);
        const rl = await checkRateLimit(`gcal-webhook:${ip}`, 120, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const channelId = request.headers.get("x-goog-channel-id");
        const resourceId = request.headers.get("x-goog-resource-id");
        const resourceState = request.headers.get("x-goog-resource-state");
        const channelToken = request.headers.get("x-goog-channel-token");

        if (!channelId || !resourceId) {
          return new Response("Missing headers", { status: 400 });
        }

        // Autenticação do canal, com o melhor dos dois lados: o token é POR
        // CANAL (HMAC do channelId), então vazar o token de um canal não
        // autentica os outros; e a ausência do segredo é FAIL-CLOSED. Uma das
        // versões aceitava a notificação sem token quando o segredo faltava —
        // isso deixa qualquer POST forjar sincronização de agenda.
        const expectedToken = channelTokenFor(channelId);
        if (!expectedToken) {
          logger.warn("[gcal-webhook] segredo do webhook ausente (fail-closed)");
          return new Response("Service Unavailable", { status: 503 });
        }
        if (!channelToken || !timingSafeEqualStr(channelToken, expectedToken)) {
          logger.warn("[gcal-webhook] token de canal inválido", { channelId });
          return new Response("Unauthorized", { status: 401 });
        }

        if (resourceState === "sync") {
          return new Response("ok");
        }

        // Idempotência: mesma notificação (message id por canal) processada 1x.
        const messageId = request.headers.get("x-goog-message-id");
        const dedupKey = messageId ? `gcal-webhook:${channelId}:${messageId}` : null;
        if (dedupKey) {
          const { data: seen } = await supabaseAdmin
            .from("idempotency_keys")
            .select("key")
            .eq("key", dedupKey)
            .maybeSingle();
          if (seen) {
            logger.info("[gcal-webhook] duplicate notification ignored", { channelId });
            return new Response("ok");
          }
        }

        // Associação canal/recurso → profissional (ownership no banco).
        const { data: token } = await supabaseAdmin
          .from("professional_calendar_tokens")
          .select("professional_id")
          .eq("gcal_channel_id", channelId)
          .eq("gcal_resource_id", resourceId)
          .maybeSingle();

        if (!token) {
          logger.warn("[gcal-webhook] unknown channel/resource");
          return new Response("Unknown channel", { status: 404 });
        }

        // Só confirma e deduplica depois que a reconciliação terminou. Antes a
        // notificação era marcada como sucesso e disparada fire-and-forget; se
        // o processo caísse ou o Google falhasse, qualquer retry era descartado
        // e a agenda ficava permanentemente divergente.
        const reconciled = await reconcileCalendarEvents(token.professional_id);
        if (reconciled.adiada || reconciled.pendente) {
          if (!reconciled.ok && !reconciled.adiada) {
            logger.error("[gcal-webhook] reconciliation failed; left pending", {
              channelId,
              professionalId: token.professional_id,
            });
          }
          // Outra releitura desta agenda está em andamento (adiada) ou chegou
          // um pedido durante esta e não deu tempo de reler de novo (pendente).
          // O pedido ficou gravado no banco e a rotina horária relê: aceita,
          // mas não marca sincronizado nem deduplica.
          return new Response("Accepted", { status: 202 });
        }
        if (!reconciled.ok) {
          logger.error("[gcal-webhook] reconciliation failed", {
            channelId,
            professionalId: token.professional_id,
          });
          return new Response("Retry later", { status: 503 });
        }
        const { markGoogleCalendarSynced } = await import("@/lib/quest/google-calendar-api.server");
        await markGoogleCalendarSynced(token.professional_id);

        if (dedupKey) {
          const { error: dedupError } = await supabaseAdmin.from("idempotency_keys").insert({
            key: dedupKey,
            scope: "gcal-webhook",
            response_status: 200,
            response_body: { ok: true, count: reconciled.count },
          });
          if (dedupError && dedupError.code !== "23505") {
            logger.error("[gcal-webhook] dedup persistence failed", dedupError);
            return new Response("Retry later", { status: 503 });
          }
        }

        return new Response("ok");
      },
    },
  },
});
