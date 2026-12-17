/**
 * Contrato BILLING (§15):
 *   POST /api/shops/:shopId/billing/stripe/portal
 */
import { recusarCompraDePlanoNoApp } from "@/lib/financeiro/compra-no-app.server";
import { createFileRoute } from "@tanstack/react-router";
import {
  apiOk,
  assertShopOwner,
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
          return apiOk(await billing.openStripePortal(params.shopId));
        } catch (e) {
          if ((e as Error).message === "STRIPE_NOT_CONFIGURED") {
            throw notConfigured("stripe_env_missing");
          }
          throw e;
        }
      }),
    },
  },
});
