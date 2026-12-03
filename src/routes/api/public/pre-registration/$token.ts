import { createFileRoute } from "@tanstack/react-router";
import { inspectPreRegistrationToken } from "@/lib/pre-registration.server";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/rate-limit.server";

export const Route = createFileRoute("/api/public/pre-registration/$token")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const ip = getClientIp(request);
        const rateLimit = await checkRateLimit(`pre_registration_inspect:${ip}`, 30, 3600);
        if (!rateLimit.allowed) return tooManyRequests(rateLimit.retryAfter);
        const result = await inspectPreRegistrationToken(params.token);
        return Response.json(result, {
          status: result.ok ? 200 : result.error === "invite_not_found" ? 404 : 410,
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
