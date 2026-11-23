/**
 * Contrato GOOGLE_CALENDAR:
 *   GET    /api/professionals/:professionalId/google-calendar  → status (sem tokens)
 *   DELETE /api/professionals/:professionalId/google-calendar  → disconnect (idempotente)
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  apiOk,
  assertCanManageProfessional,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/quest/auth-api.server";

export const Route = createFileRoute("/api/professionals/$professionalId/google-calendar/")({
  server: {
    handlers: {
      GET: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertCanManageProfessional(ctx, params.professionalId);
        const { getGoogleCalendarStatus } = await import("@/lib/quest/google-calendar-api.server");
        return apiOk(await getGoogleCalendarStatus(params.professionalId));
      }),
      DELETE: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertCanManageProfessional(ctx, params.professionalId);
        return withIdempotency(
          ctx,
          request,
          `gcal:disconnect:${params.professionalId}`,
          async () => {
            const { disconnectGoogleCalendar } =
              await import("@/lib/quest/google-calendar-api.server");
            await disconnectGoogleCalendar(params.professionalId);
            return { status: 200, body: { ok: true, data: { state: "DISCONNECTED" } } };
          },
        );
      }),
    },
  },
});
