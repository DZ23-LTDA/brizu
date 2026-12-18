/**
 * Contrato PAYMENTS (frontend congelado ad517db7):
 *   GET /api/payments/:paymentId
 * Anti-IDOR: a autorização usa o DONO do recurso (shop do pagamento), nunca
 * um shopId fornecido pelo browser. 404 antes de qualquer exposição.
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  apiOk,
  assertShopOwner,
  notFound,
  requireApiAuth,
  withApiError,
} from "@/lib/conta/auth-api.server";

export const Route = createFileRoute("/api/payments/$paymentId")({
  server: {
    handlers: {
      GET: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);

        const payments = await import("@/lib/financeiro/payments.server");
        const found = await payments.getPaymentRaw(params.paymentId);
        if (!found) throw notFound("payment_not_found");
        // OWNER-only, e não por gosto: a RLS de customer_payments e
        // tenant_payment_accounts é `is_shop_owner(...)` desde a quest252. Como
        // estas funções leem por service_role (que ignora RLS), autorizar por
        // membresia aqui CONTORNAVA a política que o banco já decidiu — um
        // profissional lia o livro de recebimentos inteiro e chegava a CRIAR a
        // connected account e a subconta do salão.
        await assertShopOwner(ctx, found.shopId);

        return apiOk(found.transaction);
      }),
    },
  },
});
