/**
 * Contrato BILLING (§15):
 *   GET /api/billing/plans
 * Planos resolvidos no servidor — nenhum price_id chega ao frontend.
 */
import { createFileRoute } from "@tanstack/react-router";
import { apiOk, requireApiAuth, withApiError } from "@/lib/quest/auth-api.server";

export const Route = createFileRoute("/api/billing/plans")({
  server: {
    handlers: {
      GET: withApiError(async ({ request }) => {
        await requireApiAuth(request);
        const billing = await import("@/lib/financeiro/billing.server");
        return apiOk(billing.listPlans());
      }),
    },
  },
});
