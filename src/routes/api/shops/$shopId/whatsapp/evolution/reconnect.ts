/**
 * Contrato EVOLUTION (§10):
 *   POST /api/shops/:shopId/whatsapp/evolution/reconnect
 * Idempotente.
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  ApiError,
  assertShopOwner,
  badRequest,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/quest/auth-api.server";

export const Route = createFileRoute("/api/shops/$shopId/whatsapp/evolution/reconnect")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertShopOwner(ctx, params.shopId);

        return withIdempotency(ctx, request, `wa:evo:reconnect:${params.shopId}`, async () => {
          const hub = await import("@/lib/quest/whatsapp.server");
          try {
            const status = await hub.reconnectEvolution(params.shopId, ctx.userId);
            return { status: 200, body: { ok: true, data: status } };
          } catch (e) {
            if (e instanceof ApiError) throw e;
            if ((e as Error).message === "NO_INSTANCE") {
              return {
                status: 400,
                body: { ok: false, error: { code: "INVALID_REQUEST", message: "no_instance" } },
              };
            }
            throw e;
          }
        });
      }),
    },
  },
});
