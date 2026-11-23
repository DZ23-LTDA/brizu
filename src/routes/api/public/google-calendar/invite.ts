/**
 * Aceite de convite Google (§3) — profissional SEM login DZ23.
 *
 * GET /api/public/google-calendar/invite?t=<token CSPRNG>
 * Consome o convite (single-use + expiração) e redireciona para o consent do
 * Google com state assinado. Não cria usuário nem membership.
 */
import { createFileRoute } from "@tanstack/react-router";
import { setCookie } from "@tanstack/react-start/server";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/rate-limit.server";

const EXPIRED_PAGE = new Response(
  "Convite expirado ou já utilizado. Peça um novo link ao responsável pela loja.",
  { status: 410, headers: { "content-type": "text/plain; charset=utf-8" } },
);

export const Route = createFileRoute("/api/public/google-calendar/invite")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const token = url.searchParams.get("t") ?? "";

        const ip = getClientIp(request);
        const rl = await checkRateLimit(`gcal-invite-accept:${ip}`, 20, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const gcal = await import("@/lib/quest/google-calendar-api.server");
        const consumed = await gcal.consumeGoogleConnectInvite(token);
        if (!consumed) return EXPIRED_PAGE;

        if (!gcal.getGoogleEnv().clientId || !gcal.getGoogleEnv().clientSecret) {
          return new Response("Google OAuth não configurado", { status: 503 });
        }
        const state = gcal.signOAuthState("invite", consumed.professionalId);
        setCookie(gcal.OAUTH_STATE_COOKIE, state.split(".")[3]!, gcal.oauthStateCookieOptions());
        return Response.redirect(gcal.buildAuthorizationUrl(state, url.origin), 302);
      },
    },
  },
});
