/**
 * Contrato GOOGLE_CALENDAR:
 *   POST /api/professionals/:professionalId/google-calendar/sync
 * Sincronização segura para repetição (janela deslizante) — idempotente.
 * Reusa reconcileCalendarEvents + watch do backend existente (§5/§6).
 */
import { createFileRoute } from "@tanstack/react-router";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

// Schema pós-215 (migration 216) ainda não está nos tipos gerados do Supabase.

import {
  assertCanManageProfessional,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/quest/auth-api.server";

export const Route = createFileRoute("/api/professionals/$professionalId/google-calendar/sync")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertCanManageProfessional(ctx, params.professionalId);

        return withIdempotency(ctx, request, `gcal:sync:${params.professionalId}`, async () => {
          const gcal = await import("@/lib/quest/google-calendar-api.server");
          const row = await gcal.getCalendarTokenRow(params.professionalId);
          if (!row) return { status: 409, body: { ok: false, error: { code: "NOT_CONFIGURED" } } };

          try {
            const { reconcileCalendarEvents, watchProfessionalCalendar } =
              await import("@/lib/google-calendar.server");
            const reconciled = await reconcileCalendarEvents(params.professionalId);
            if (!reconciled.ok)
              return { status: 503, body: { ok: false, error: { code: "SYNC_INCOMPLETE" } } };
            const watch = await watchProfessionalCalendar(params.professionalId);
            if (!watch.ok)
              return { status: 503, body: { ok: false, error: { code: "WATCH_UNCONFIRMED" } } };
            const receipt = await supabaseAdmin
              .from("professional_calendar_tokens")
              .update({
                last_synced_at: new Date().toISOString(),
                state: "CONNECTED",
                error_message: null,
              })
              .eq("professional_id", params.professionalId)
              .eq("provider", "google")
              .select("professional_id")
              .maybeSingle();
            if (receipt.error || receipt.data?.professional_id !== params.professionalId)
              return {
                status: 503,
                body: { ok: false, error: { code: "SYNC_STATE_UNCONFIRMED" } },
              };
            return {
              status: 200,
              body: { ok: true, data: await gcal.getGoogleCalendarStatus(params.professionalId) },
            };
          } catch (e) {
            const msg = e instanceof Error ? e.message : "ERROR";
            if (msg === "TOKEN_EXPIRED")
              return { status: 409, body: { ok: false, error: { code: "TOKEN_EXPIRED" } } };
            return { status: 503, body: { ok: false, error: { code: "SYNC_INCOMPLETE" } } };
          }
        });
      }),
    },
  },
});
