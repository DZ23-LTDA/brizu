/**
 * Contrato META BYOC (§9):
 *   POST /api/shops/:shopId/whatsapp/meta/test
 * Valida o token contra a Graph API e atualiza o estado real da conexão.
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  apiOk,
  ApiError,
  assertShopOwner,
  notConfigured,
  requireApiAuth,
  withApiError,
} from "@/lib/conta/auth-api.server";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";

export const Route = createFileRoute("/api/shops/$shopId/whatsapp/meta/test")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertShopOwner(ctx, params.shopId);

        // Chamada à Graph API: limitar para não estourar cota Meta.
        const ip = getClientIp(request);
        const rl = await checkRateLimit(`wa-meta-test:${params.shopId}:${ip}`, 10, 300);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const hub = await import("@/lib/atendimento/whatsapp.server");
        try {
          return apiOk(await hub.testMetaConnection(params.shopId, ctx.userId));
        } catch (e) {
          if (e instanceof ApiError) throw e;
          if ((e as Error).message === "META_NOT_CONFIGURED") {
            throw notConfigured("meta_credentials_missing");
          }
          throw e;
        }
      }),
    },
  },
});
