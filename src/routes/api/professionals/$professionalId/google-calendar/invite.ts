/**
 * Contrato GOOGLE_CALENDAR:
 *   POST /api/professionals/:professionalId/google-calendar/invite
 * Convite temporário para profissional SEM login DZ23 conectar o Google dele
 * (§3): CSPRNG, single-use, expiração, binding tenant+professional.
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  apiOk,
  assertCanManageProfessional,
  requireApiAuth,
  withApiError,
} from "@/lib/quest/auth-api.server";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/rate-limit.server";

export const Route = createFileRoute("/api/professionals/$professionalId/google-calendar/invite")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        const professional = await assertCanManageProfessional(ctx, params.professionalId);

        const rl = await checkRateLimit(`gcal-invite:${ctx.userId}`, 10, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const gcal = await import("@/lib/quest/google-calendar-api.server");
        const invite = await gcal.createGoogleConnectInvite({
          shopId: professional.shop_id,
          professionalId: params.professionalId,
          createdBy: ctx.userId,
          origin: new URL(request.url).origin,
        });
        return apiOk(invite);
      }),
    },
  },
});
