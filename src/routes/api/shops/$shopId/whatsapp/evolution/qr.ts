/**
 * Contrato EVOLUTION (§10):
 *   POST /api/shops/:shopId/whatsapp/evolution/qr
 * QR efêmero com expiração explícita (não idempotente — sempre novo QR).
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  apiOk,
  ApiError,
  assertShopOwner,
  badRequest,
  requireApiAuth,
  withApiError,
} from "@/lib/conta/auth-api.server";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { assertPlanoEmDia } from "@/lib/loja/plano-na-rota.server";

export const Route = createFileRoute("/api/shops/$shopId/whatsapp/evolution/qr")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertShopOwner(ctx, params.shopId);
        await assertPlanoEmDia(params.shopId);

        const ip = getClientIp(request);
        const rl = await checkRateLimit(`wa-evo-qr:${params.shopId}:${ip}`, 15, 300);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const hub = await import("@/lib/atendimento/whatsapp.server");
        try {
          return apiOk(await hub.refreshEvolutionQr(params.shopId, ctx.userId));
        } catch (e) {
          if (e instanceof ApiError) throw e;
          if ((e as Error).message === "NO_INSTANCE") throw badRequest("no_instance");
          if (
            (e as Error).message.startsWith("EVOLUTION_OPERATION_IN_PROGRESS:") ||
            (e as Error).message === "EVOLUTION_OPERATION_SUPERSEDED"
          ) {
            return new Response(
              JSON.stringify({
                ok: false,
                error: {
                  code: "OPERATION_IN_PROGRESS",
                  message: "evolution_operation_in_progress",
                },
              }),
              { status: 409, headers: { "content-type": "application/json" } },
            );
          }
          throw e;
        }
      }),
    },
  },
});
