/**
 * Contrato GOOGLE_CALENDAR:
 *   POST /api/professionals/:professionalId/google-calendar/connect
 * OAuth server-side: devolve apenas a authorizationUrl; state assinado com o
 * professionalId. Nenhum token passa pelo browser.
 */
import { createFileRoute } from "@tanstack/react-router";
import { setCookie } from "@tanstack/react-start/server";
import { z } from "zod";
import {
  apiError,
  apiOk,
  assertPodeConectarGoogleDoProfissional,
  requireApiAuth,
  withApiError,
} from "@/lib/conta/auth-api.server";
import { assertPlanoEmDia } from "@/lib/loja/plano-na-rota.server";

export const Route = createFileRoute("/api/professionals/$professionalId/google-calendar/connect")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        const profissional = await assertPodeConectarGoogleDoProfissional(
          ctx,
          params.professionalId,
        );
        await assertPlanoEmDia(profissional.shop_id);

        const body = await request.json().catch(() => ({}));
        const { redirectTo, origem } = z
          .object({
            redirectTo: z.string().url().optional(),
            // "assistente": o Google devolve ao /configurar (passo do Google).
            origem: z.enum(["perfil", "assistente"]).optional(),
          })
          .parse(body ?? {});

        const gcal = await import("@/lib/quest/google-calendar-api.server");
        if (!gcal.getGoogleEnv().clientId || !gcal.getGoogleEnv().clientSecret) {
          return apiError(503, "NOT_CONFIGURED", "google_oauth_not_configured");
        }
        const origin = redirectTo ? new URL(redirectTo).origin : new URL(request.url).origin;
        const state = await gcal.iniciarOAuthGoogle(
          origem === "assistente" ? "wiz" : "pro",
          params.professionalId,
          ctx.userId,
        );
        setCookie(
          gcal.nomeCookieOAuth(state),
          state.split(".")[3]!,
          gcal.oauthStateCookieOptions(),
        );
        return apiOk({ authorizationUrl: gcal.buildAuthorizationUrl(state, origin) });
      }),
    },
  },
});
