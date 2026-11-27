/**
 * Contrato GOOGLE_CALENDAR:
 *   PATCH /api/professionals/:professionalId/google-calendar/calendar
 * Seleciona o calendário de trabalho (idempotente — exige Idempotency-Key).
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

// Schema pós-215 (migration 216) ainda não está nos tipos gerados do Supabase.

import {
  assertCanManageProfessional,
  badRequest,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/quest/auth-api.server";

export const Route = createFileRoute("/api/professionals/$professionalId/google-calendar/calendar")(
  {
    server: {
      handlers: {
        PATCH: withApiError(async ({ request, params }) => {
          const ctx = await requireApiAuth(request);
          await assertCanManageProfessional(ctx, params.professionalId);

          const body = await request.json().catch(() => null);
          const parsed = z.object({ calendarId: z.string().min(1).max(512) }).safeParse(body);
          if (!parsed.success) throw badRequest("calendar_id_required");

          return withIdempotency(
            ctx,
            request,
            `gcal:calendar:${params.professionalId}`,
            async () => {
              const gcal = await import("@/lib/quest/google-calendar-api.server");
              const row = await gcal.getCalendarTokenRow(params.professionalId);
              // sem Google conectado ainda: transitório (conectar e repetir a mesma
              // chave de idempotência tem de funcionar, não devolver 409 gravado)
              if (!row)
                return {
                  status: 409,
                  body: { ok: false, error: { code: "NOT_CONFIGURED" } },
                  transitoria: true as const,
                };

              // Valida posse do calendário antes de gravar (evita apontar para
              // calendário de terceiros).
              const calendars = await gcal
                .listGoogleCalendars(params.professionalId)
                .catch(() => []);
              const chosen = calendars.find((c) => c.id === parsed.data.calendarId);
              if (!chosen)
                return { status: 400, body: { ok: false, error: { code: "INVALID_CALENDAR" } } };

              await supabaseAdmin
                .from("professional_calendar_tokens")
                .update({
                  calendar_id: chosen.id,
                  calendar_name: chosen.name,
                  updated_at: new Date().toISOString(),
                })
                .eq("professional_id", params.professionalId)
                .eq("provider", "google");
              return {
                status: 200,
                body: { ok: true, data: await gcal.getGoogleCalendarStatus(params.professionalId) },
              };
            },
          );
        }),
      },
    },
  },
);
