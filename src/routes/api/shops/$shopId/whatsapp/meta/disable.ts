/**
 * Contrato META BYOC (§9):
 *   POST /api/shops/:shopId/whatsapp/meta/disable
 * Desativa a conexão sem apagar credenciais (reversível). Idempotente.
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  ApiError,
  assertShopOwner,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/conta/auth-api.server";

export const Route = createFileRoute("/api/shops/$shopId/whatsapp/meta/disable")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertShopOwner(ctx, params.shopId);

        return withIdempotency(ctx, request, `wa:meta:disable:${params.shopId}`, async () => {
          const hub = await import("@/lib/atendimento/whatsapp.server");
          try {
            const result = await hub.disableMeta(params.shopId, ctx.userId);
            return { status: 200, body: { ok: true, data: result } };
          } catch (e) {
            if (e instanceof ApiError) throw e;
            if ((e as Error).message === "META_NOT_CONFIGURED") {
              return {
                status: 503,
                body: {
                  ok: false,
                  error: { code: "NOT_CONFIGURED", message: "meta_not_configured" },
                },
              };
            }
            throw e;
          }
        });
      }),
    },
  },
});
