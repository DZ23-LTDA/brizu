/**
 * Contrato WHATSAPP HUB (§8):
 *   PATCH /api/shops/:shopId/whatsapp/provider
 * Troca META|EVOLUTION preservando histórico de conversas/CRM. Idempotente.
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  ApiError,
  assertShopOwner,
  badRequest,
  forbidden,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/conta/auth-api.server";

export const Route = createFileRoute("/api/shops/$shopId/whatsapp/provider")({
  server: {
    handlers: {
      PATCH: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertShopOwner(ctx, params.shopId);

        const body = await request
          .clone()
          .json()
          .catch(() => null);
        const parsed = z.object({ provider: z.enum(["META", "EVOLUTION"]) }).safeParse(body);
        if (!parsed.success) throw badRequest("invalid_provider");

        return withIdempotency(ctx, request, `wa:provider:${params.shopId}`, async () => {
          const hub = await import("@/lib/atendimento/whatsapp.server");
          try {
            const result = await hub.switchProvider(
              params.shopId,
              parsed.data.provider,
              ctx.userId,
            );
            return { status: 200, body: { ok: true, data: result } };
          } catch (e) {
            if (e instanceof ApiError) throw e;
            const msg = (e as Error).message;
            if (msg === "META_NOT_READY" || msg === "EVOLUTION_NOT_READY") {
              return {
                status: 503,
                body: { ok: false, error: { code: "NOT_CONFIGURED", message: msg } },
              };
            }
            if (msg.includes("shop_is_read_only")) throw forbidden("shop_is_read_only");
            throw e;
          }
        });
      }),
    },
  },
});
