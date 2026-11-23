/**
 * Contrato WOOVI (§16):
 *   GET /api/billing/woovi/charges/:chargeId
 * Apenas membros da loja dona da charge podem ler (anti-IDOR).
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  apiOk,
  assertShopMember,
  notFound,
  requireApiAuth,
  withApiError,
} from "@/lib/quest/auth-api.server";

export const Route = createFileRoute("/api/billing/woovi/charges/$chargeId")({
  server: {
    handlers: {
      GET: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);

        const billing = await import("@/lib/quest/billing.server");
        const charge = await billing.getPixChargeWithTenant(params.chargeId);
        if (!charge) throw notFound("charge_not_found");

        // Autorização resolvida pelo tenant dono da charge, não pelo caller.
        await assertShopMember(ctx, charge.shopId);
        const { shopId: _tenant, ...summary } = charge;
        return apiOk(summary);
      }),
    },
  },
});
