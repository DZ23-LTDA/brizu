/**
 * Contrato BILLING (§15):
 *   POST /api/shops/:shopId/billing/stripe/portal
 */
import { recusarCompraDePlanoNoApp } from "@/lib/financeiro/compra-no-app.server";
import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/infra/logger";
import {
  ApiError,
  apiOk,
  assertShopOwner,
  forbidden,
  notConfigured,
  requireApiAuth,
  withApiError,
} from "@/lib/conta/auth-api.server";

export const Route = createFileRoute("/api/shops/$shopId/billing/stripe/portal")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        // regra das lojas: no app o portal (troca de plano e pagamento) não abre
        recusarCompraDePlanoNoApp(request);
        const ctx = await requireApiAuth(request);
        await assertShopOwner(ctx, params.shopId);

        const billing = await import("@/lib/financeiro/billing.server");
        try {
          return apiOk(await billing.openStripePortal(params.shopId, ctx.userId));
        } catch (e) {
          const { message } = e as Error;
          if (message === "STRIPE_NOT_CONFIGURED") throw notConfigured("stripe_env_missing");
          if (message === "FORBIDDEN") throw forbidden();
          if (message === "SEM_CADASTRO_NO_PROVEDOR") throw new ApiError(409, "NO_BILLING_ACCOUNT");
          if (message === "CADASTRO_MISTURADO") throw new ApiError(409, "SHARED_BILLING_ACCOUNT");
          logger.error("[billing] portal do provedor não abriu", e, { loja: params.shopId });
          throw e;
        }
      }),
    },
  },
});
