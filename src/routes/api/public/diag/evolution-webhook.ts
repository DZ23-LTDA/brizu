import { createFileRoute } from "@tanstack/react-router";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/rate-limit.server";

/**
 * Diagnóstico do webhook Evolution.
 * Protegido por header `x-diag-key` == DZ23_CONNECT_API_KEY.
 * GET  /api/public/diag/evolution-webhook?instance=<name>   → mostra config atual
 * POST /api/public/diag/evolution-webhook?instance=<name>   → reinstala webhook
 */

async function run(instance: string, reset: boolean) {
  const { findWebhook, setWebhook, buildWebhookUrl, getConnectionState } =
    await import("@/lib/evolution.server");
  const expectedUrl = buildWebhookUrl(instance);
  const out: Record<string, unknown> = { instance, expectedUrl };

  try {
    out.connection = await getConnectionState(instance);
  } catch (e) {
    out.connectionError = (e as Error).message;
  }
  try {
    out.current = await findWebhook(instance);
  } catch (e) {
    out.findError = (e as Error).message;
  }
  if (reset) {
    try {
      out.setResult = await await (async () => {
        // Registrar o webhook SEM o header de autenticação deixava a
        // instância permanentemente em 401: o receptor exige o bearer.
        // Um endpoint de diagnóstico que quebra o que diagnostica é pior
        // que não ter diagnóstico.
        const { ensureShopWebhookSecret } = await import("@/lib/evolution.functions");
        const seg = await ensureShopWebhookSecret(instance);
        return setWebhook(instance, expectedUrl, { Authorization: `Bearer ${seg}` });
      })();
      out.reset = true;
    } catch (e) {
      out.setError = (e as Error).message;
    }
  }
  return out;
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
