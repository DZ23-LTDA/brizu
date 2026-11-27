/**
 * Contrato PAYMENTS (frontend congelado ad517db7):
 *   POST /api/payments/:paymentId/refund   (idempotente)
 * Backend decide provider/conta destino/valor de fee; browser só solicita.
 * Anti-IDOR: autorização pelo dono do pagamento.
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  assertShopOwner,
  badRequest,
  notFound,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/quest/auth-api.server";

const bodySchema = z.object({
  amountCents: z.number().int().positive().optional(),
});

export const Route = createFileRoute("/api/payments/$paymentId/refund")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);

        const payments = await import("@/lib/quest/payments.server");
        const found = await payments.getPaymentRaw(params.paymentId);
        if (!found) throw notFound("payment_not_found");
        // Reembolso mexe em dinheiro real: a RLS de payment_refunds e a RPC
        // request_refund exigem o DONO. Antes, um membro `professional` conseguia
        // criar reembolso + lançamento no ledger (reproduzido em transação revertida).
        await assertShopOwner(ctx, found.shopId);

        const body = await request.json().catch(() => null);
        const parsed = bodySchema.safeParse(body ?? {});
        if (!parsed.success) throw badRequest("invalid_refund_body");

        return withIdempotency(ctx, request, `payments:refund:${params.paymentId}`, async () => {
          try {
            const result = await payments.requestRefund(params.paymentId, parsed.data.amountCents);
            return { status: 200, body: { ok: true, data: result } };
          } catch (e) {
            const msg = (e as Error).message;
            if (msg === "PAYMENT_NOT_REFUNDABLE") {
              return {
                status: 409,
                body: {
                  ok: false,
                  error: { code: "INVALID_REQUEST", message: "payment_not_refundable" },
                },
              };
            }
            if (msg === "PAYMENT_PROVIDER_NOT_SUPPORTED" || msg === "REFUND_STRIPE_NOT_AVAILABLE") {
              // Linha antiga (ex.: Woovi, fora dos recebimentos desde 2026-11-27), ou
              // estorno Stripe ainda sem a cobrança de cliente final pela conta
              // Connect: não há como estornar daqui. Devolução manual.
              return {
                status: 409,
                body: {
                  ok: false,
                  error: {
                    code: "INVALID_REQUEST",
                    message:
                      msg === "PAYMENT_PROVIDER_NOT_SUPPORTED"
                        ? "refund_provider_not_supported"
                        : "refund_stripe_not_available",
                  },
                },
              };
            }
            if (msg === "INVALID_REFUND_AMOUNT") {
              return {
                status: 400,
                body: {
                  ok: false,
                  error: { code: "INVALID_REQUEST", message: "invalid_refund_amount" },
                },
              };
            }
            throw e;
          }
        });
      }),
    },
  },
});
