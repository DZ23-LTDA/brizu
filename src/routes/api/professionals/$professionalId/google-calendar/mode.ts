/**
 * Contrato GOOGLE_CALENDAR:
 *   PATCH /api/professionals/:professionalId/google-calendar/mode
 * Define o modo: DZ23_ONLY | GOOGLE_SYNC | GOOGLE_PRIMARY_AVAILABILITY.
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

// Schema pós-215 (migration 216) ainda não está nos tipos gerados do Supabase.

import {
  ApiError,
  assertPodeConectarGoogleDoProfissional,
  badRequest,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/conta/auth-api.server";

export const Route = createFileRoute("/api/professionals/$professionalId/google-calendar/mode")({
  server: {
    handlers: {
      PATCH: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertPodeConectarGoogleDoProfissional(ctx, params.professionalId);

        const body = await request
          .clone()
          .json()
          .catch(() => null);
        const parsed = z
          .object({ mode: z.enum(["DZ23_ONLY", "GOOGLE_SYNC", "GOOGLE_PRIMARY_AVAILABILITY"]) })
          .safeParse(body);
        if (!parsed.success) throw badRequest("invalid_mode");

        return withIdempotency(ctx, request, `gcal:mode:${params.professionalId}`, async () => {
          const gcal = await import("@/lib/quest/google-calendar-api.server");
          const { data: conexoes, error } = await supabaseAdmin
            .from("professional_calendar_tokens")
            .update({ mode: parsed.data.mode, updated_at: new Date().toISOString() })
            .eq("professional_id", params.professionalId)
            .eq("provider", "google")
            .select("id");
          if (error) throw new ApiError(503, "MODE_NOT_SAVED");
          // DZ23_ONLY dispensa conexão; os outros modos sem conta conectada não gravam nada
          if (conexoes.length === 0 && parsed.data.mode !== "DZ23_ONLY") {
            throw new ApiError(409, "NOT_CONFIGURED");
          }
          return {
            status: 200,
            body: { ok: true, data: await gcal.getGoogleCalendarStatus(params.professionalId) },
          };
        });
      }),
    },
  },
});
