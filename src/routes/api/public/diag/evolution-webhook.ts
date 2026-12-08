import { createFileRoute } from "@tanstack/react-router";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/rate-limit.server";

/**
 * Diagnóstico do webhook Evolution.
 * Protegido por header `x-diag-key` == DZ23_CONNECT_API_KEY.
 * GET  /api/public/diag/evolution-webhook?instance=<name>   → mostra config atual
 * POST /api/public/diag/evolution-webhook?instance=<name>   → reinstala webhook
 */

async function run(instance: string, reset: boolean) {
  const { diagnosticarWebhookEvolution } = await import("@/lib/evolution-diag.server");
  return diagnosticarWebhookEvolution(instance, reset);
}

export const Route = createFileRoute("/api/public/diag/evolution-webhook")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const ip = getClientIp(request);
        const rl = await checkRateLimit(`diag-evolution-webhook:${ip}`, 6, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);
        const key = process.env.DZ23_CONNECT_API_KEY ?? "";
        const provided = request.headers.get("x-diag-key") || "";
        const { timingSafeEqual } = await import("crypto");
        const a = Buffer.from(key);
        const b = Buffer.from(provided);
        if (!key || a.length !== b.length || !timingSafeEqual(a, b))
          return new Response("unauthorized", { status: 401 });

        const url = new URL(request.url);
        const instance = url.searchParams.get("instance");
        if (!instance) return new Response("missing instance", { status: 400 });
        return Response.json(await run(instance, false));
      },
      POST: async ({ request }) => {
        const ip = getClientIp(request);
        const rl = await checkRateLimit(`diag-evolution-webhook:${ip}`, 6, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);
        const key = process.env.DZ23_CONNECT_API_KEY ?? "";
        const provided = request.headers.get("x-diag-key") || "";
        const { timingSafeEqual } = await import("crypto");
        const a = Buffer.from(key);
        const b = Buffer.from(provided);
        if (!key || a.length !== b.length || !timingSafeEqual(a, b))
          return new Response("unauthorized", { status: 401 });

        const url = new URL(request.url);
        const instance = url.searchParams.get("instance");
        if (!instance) return new Response("missing instance", { status: 400 });
        return Response.json(await run(instance, true));
      },
    },
  },
});
