/**
 * Contrato PAYMENTS (frontend congelado ad517db7):
 *   POST /api/payments/:paymentId/refund   (idempotente)
 * Backend decide provider/conta destino/valor de fee; browser só solicita.
 * Anti-IDOR: autorização pelo dono do pagamento.
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  assertDonaDaLoja,
  badRequest,
  notFound,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/conta/auth-api.server";

const bodySchema = z.object({
  amountCents: z.number().int().positive().optional(),
});

export const Route = createFileRoute("/api/payments/$paymentId/refund")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);

        const payments = await import("@/lib/financeiro/payments.server");
        const found = await payments.getPaymentRaw(params.paymentId);
        if (!found) throw notFound("payment_not_found");
        // Reembolso mexe em dinheiro real: só a dona ou a sócia (decisão da dona, 25/12).
        // Antes, um membro `professional` conseguia criar reembolso + lançamento no
        // ledger (reproduzido em transação revertida).
        await assertDonaDaLoja(ctx, found.shopId);

        const body = await request
          .clone()
          .json()
          .catch(() => null);
        const parsed = bodySchema.safeParse(body ?? {});
        if (!parsed.success) throw badRequest("invalid_refund_body");

        // a chave do pedido também é a chave da RESERVA do estorno Stripe (B11.5)
        // (o prefixo separa as chaves do navegador das automáticas `auto:<motivo>`;
        // formato e tamanho já validados por requireIdempotencyKey)
        const chave = `pedido:${request.headers.get("idempotency-key")?.trim() ?? ""}`;

        // O valor entra no escopo: a mesma chave com OUTRO valor não devolve a
        // resposta gravada do primeiro; vai até a reserva, que a recusa
        // (IDEMPOTENCY_KEY_REUSED).
        const escopo = `payments:refund:${params.paymentId}:${parsed.data.amountCents ?? "saldo"}`;
        return withIdempotency(ctx, request, escopo, async () => {
          const recusa = (status: number, message: string) => ({
            status,
            body: { ok: false, error: { code: "INVALID_REQUEST", message } },
          });
          try {
            const result = await payments.requestRefund(params.paymentId, parsed.data.amountCents, {
              chave,
              requestedBy: ctx.userId,
            });
            return { status: 200, body: { ok: true, data: result } };
          } catch (e) {
            const msg = (e as Error).message;
            if (msg === "PAYMENT_NOT_REFUNDABLE") return recusa(409, "payment_not_refundable");
            if (msg === "PAYMENT_PROVIDER_NOT_SUPPORTED") {
              // Linha antiga (ex.: Woovi, fora dos recebimentos desde 2026-11-27):
              // não há como estornar daqui. Devolução manual.
              return recusa(409, "refund_provider_not_supported");
            }
            if (msg === "INVALID_REFUND_AMOUNT") return recusa(400, "invalid_refund_amount");
            if (msg === "IDEMPOTENCY_KEY_REUSED") return recusa(409, "idempotency_key_reused");
            if (msg === "REFUND_REJECTED_BY_PROVIDER")
              return recusa(409, "refund_rejected_by_provider");
            if (msg === "REFUND_FAILED") return recusa(409, "refund_failed");
            // espera o Brizu refazer o repasse; depois, o mesmo pedido vale: a resposta não é gravada
            if (msg === "REFUND_TRANSFER_PENDING")
              return { ...recusa(409, "refund_transfer_pending"), transitoria: true as const };
            if (msg === "IDEMPOTENCY_KEY_REQUIRED") return recusa(400, "idempotency_key_required");
            if (
              msg === "REFUND_PROVIDER_UNAVAILABLE" ||
              msg === "REFUND_RECONCILE_PENDING" ||
              msg.startsWith("REFUND_RESERVE_FAILED") ||
              msg.startsWith("REFUND_READ_FAILED") ||
              msg.startsWith("REFUND_APPLY_FAILED")
            ) {
              // resultado incerto na Stripe: a reserva fica aberta e NÃO se grava a
              // resposta, para o mesmo Idempotency-Key concluir o MESMO estorno
              return {
                status: 503,
                body: {
                  ok: false,
                  error: { code: "RETRY", message: "refund_provider_unavailable" },
                },
                transitoria: true as const,
              };
            }
            throw e;
          }
        });
      }),
    },
  },
});
