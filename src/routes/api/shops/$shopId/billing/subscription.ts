/**
 * Contrato BILLING (§15):
 *   GET /api/shops/:shopId/billing/subscription
 */
import { createFileRoute } from "@tanstack/react-router";
import { apiOk, assertShopMember, requireApiAuth, withApiError } from "@/lib/conta/auth-api.server";

export const Route = createFileRoute("/api/shops/$shopId/billing/subscription")({
  server: {
    handlers: {
      GET: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertShopMember(ctx, params.shopId);

        const billing = await import("@/lib/financeiro/billing.server");
        return apiOk(await billing.getSubscriptionSummary(params.shopId));
      }),
    },
  },
});
