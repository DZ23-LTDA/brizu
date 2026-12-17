/**
 * Contrato PAYMENTS (frontend congelado ad517db7):
 *   GET /api/shops/:shopId/payments?from&to
 * Recebimentos de CLIENTE FINAL do próprio tenant (customer_payments).
 * Nunca mistura com SaaS billing (subscriptions/pix_charges).
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  apiOk,
  assertShopOwner,
  badRequest,
  requireApiAuth,
  withApiError,
} from "@/lib/conta/auth-api.server";

export const Route = createFileRoute("/api/shops/$shopId/payments/")({
  server: {
    handlers: {
      GET: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        // OWNER-only, e não por gosto: a RLS de customer_payments e
        // tenant_payment_accounts é `is_shop_owner(...)` desde a quest252. Como
        // estas funções leem por service_role (que ignora RLS), autorizar por
        // membresia aqui CONTORNAVA a política que o banco já decidiu — um
        // profissional lia o livro de recebimentos inteiro e chegava a CRIAR a
        // connected account e a subconta do salão.
        await assertShopOwner(ctx, params.shopId);

        const url = new URL(request.url);
        const from = url.searchParams.get("from") ?? undefined;
        const to = url.searchParams.get("to") ?? undefined;
        for (const [name, value] of [
          ["from", from],
          ["to", to],
        ] as const) {
          if (value !== undefined && Number.isNaN(Date.parse(value))) {
            throw badRequest(`invalid_${name}`);
          }
        }

        const payments = await import("@/lib/financeiro/payments.server");
        return apiOk(await payments.listPayments(params.shopId, { from, to }));
      }),
    },
  },
});
