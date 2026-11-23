/**
 * Contrato GOOGLE_CALENDAR:
 *   GET /api/professionals/:professionalId/google-calendar/calendars
 * Lista calendários do profissional conectado (Google CalendarList API).
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  apiError,
  apiOk,
  assertCanManageProfessional,
  requireApiAuth,
  withApiError,
} from "@/lib/quest/auth-api.server";

export const Route = createFileRoute(
  "/api/professionals/$professionalId/google-calendar/calendars",
)({
  server: {
    handlers: {
      GET: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertCanManageProfessional(ctx, params.professionalId);
        const { listGoogleCalendars } = await import("@/lib/quest/google-calendar-api.server");
        try {
          return apiOk(await listGoogleCalendars(params.professionalId));
        } catch (e) {
          const msg = e instanceof Error ? e.message : "ERROR";
          if (msg === "TOKEN_EXPIRED") return apiError(409, "TOKEN_EXPIRED");
          return apiError(500, "ERROR");
        }
      }),
    },
  },
});
