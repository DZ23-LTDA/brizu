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
          await supabaseAdmin
            .from("professional_calendar_tokens")
            .update({ mode: parsed.data.mode, updated_at: new Date().toISOString() })
            .eq("professional_id", params.professionalId)
            .eq("provider", "google");
          // Modo DZ23_ONLY dispensa conexão; o status reflete o estado real.
          return {
            status: 200,
            body: { ok: true, data: await gcal.getGoogleCalendarStatus(params.professionalId) },
          };
        });
      }),
    },
  },
});
