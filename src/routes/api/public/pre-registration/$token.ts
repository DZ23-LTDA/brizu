import { createFileRoute } from "@tanstack/react-router";
import { inspectPreRegistrationToken } from "@/lib/plataforma/pre-registration.server";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";

export const Route = createFileRoute("/api/public/pre-registration/$token")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const ip = getClientIp(request);
        const rateLimit = await checkRateLimit(`pre_registration_inspect:${ip}`, 30, 3600);
        if (!rateLimit.allowed) return tooManyRequests(rateLimit.retryAfter);
        const result = await inspectPreRegistrationToken(params.token);
        // 404 convite inexistente; 503 falha passageira (consulta ou abertura:
        // vale tentar de novo); 410 convite que não serve mais
        const status = result.ok
          ? 200
          : result.error === "invite_not_found"
            ? 404
            : [
                  "invite_lookup_failed",
                  "pre_registration_lookup_failed",
                  "invite_open_failed",
                ].includes(result.error)
              ? 503
              : 410;
        return Response.json(result, {
          status,
          headers: {
            "Cache-Control": "no-store, private",
            "Referrer-Policy": "no-referrer",
            "X-Robots-Tag": "noindex, nofollow, noarchive",
          },
        });
      },
    },
  },
});
