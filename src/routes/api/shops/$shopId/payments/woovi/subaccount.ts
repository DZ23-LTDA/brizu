/**
 * Contrato PAYMENTS (frontend congelado ad517db7):
 *   POST /api/shops/:shopId/payments/woovi/subaccount   (idempotente)
 * Woovi: subaccount por tenant; o backend resolve tenant → subaccount.
 * O browser nunca escolhe subaccount. Idempotente por tenant (replay devolve
 * a mesma subaccount via correlationID dz23_sub_<shopId>).
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  assertShopOwner,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/quest/auth-api.server";

export const Route = createFileRoute("/api/shops/$shopId/payments/woovi/subaccount")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        // OWNER-only, e não por gosto: a RLS de customer_payments e
        // tenant_payment_accounts é `is_shop_owner(...)` desde a quest252. Como
        // estas funções leem por service_role (que ignora RLS), autorizar por
        // membresia aqui CONTORNAVA a política que o banco já decidiu — um
        // profissional lia o livro de recebimentos inteiro e chegava a CRIAR a
        // connected account e a subconta do salão.
        await assertShopOwner(ctx, params.shopId);

        return withIdempotency(
          ctx,
          request,
          `payments:woovi-subaccount:${params.shopId}`,
          async () => {
            const payments = await import("@/lib/quest/payments.server");
            const result = await payments.ensureWooviSubaccount(params.shopId);
            return { status: 200, body: { ok: true, data: result } };
          },
        );
      }),
    },
  },
});
