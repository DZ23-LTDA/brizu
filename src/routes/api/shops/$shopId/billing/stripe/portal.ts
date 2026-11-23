/**
 * Contrato BILLING (§15):
 *   POST /api/shops/:shopId/billing/stripe/portal
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  apiOk,
  assertShopOwner,
  notConfigured,
  requireApiAuth,
  withApiError,
} from "@/lib/quest/auth-api.server";

export const Route = createFileRoute("/api/shops/$shopId/billing/stripe/portal")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertShopOwner(ctx, params.shopId);

        const billing = await import("@/lib/quest/billing.server");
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
