/**
 * Contrato GOOGLE_CALENDAR:
 *   POST /api/professionals/:professionalId/google-calendar/invite
 * Convite temporário para profissional SEM login DZ23 conectar o Google dele
 * (§3): CSPRNG, single-use, expiração, binding tenant+professional.
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  apiOk,
  assertPodeConectarGoogleDoProfissional,
  requireApiAuth,
  withApiError,
} from "@/lib/conta/auth-api.server";
import { assertPlanoEmDia } from "@/lib/loja/plano-na-rota.server";
import { checkRateLimit, tooManyRequests } from "@/lib/infra/rate-limit.server";

export const Route = createFileRoute("/api/professionals/$professionalId/google-calendar/invite")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        const professional = await assertPodeConectarGoogleDoProfissional(
          ctx,
          params.professionalId,
        );
        await assertPlanoEmDia(professional.shop_id);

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
