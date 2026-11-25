/**
 * Contrato BILLING (§15):
 *   POST /api/shops/:shopId/billing/stripe/checkout
 * Idempotente. Status de assinatura só muda via webhook assinado.
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  assertShopOwner,
  badRequest,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/quest/auth-api.server";

export const Route = createFileRoute("/api/shops/$shopId/billing/stripe/checkout")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertShopOwner(ctx, params.shopId);

        const body = await request.json().catch(() => null);
        const parsed = z.object({ planCode: z.string().min(3).max(64) }).safeParse(body);
        if (!parsed.success) throw badRequest("invalid_plan_code");

        return withIdempotency(ctx, request, `billing:checkout:${params.shopId}`, async () => {
          const billing = await import("@/lib/quest/billing.server");
          try {
            const result = await billing.createStripeCheckout(
              params.shopId,
              parsed.data.planCode,
              ctx.userId,
            );
            return { status: 200, body: { ok: true, data: result } };
          } catch (e) {
            const msg = (e as Error).message;
            if (msg === "STRIPE_NOT_CONFIGURED") {
              return {
                status: 503,
                body: {
                  ok: false,
                  error: { code: "NOT_CONFIGURED", message: "stripe_env_missing" },
                },
              };
            }
            if (msg === "INVALID_PLAN_CODE") {
              return {
                status: 400,
                body: {
                  ok: false,
                  error: { code: "INVALID_REQUEST", message: "invalid_plan_code" },
                },
              };
            }
            if (msg === "PIX_EM_DIA") {
              // "Pix vale até acabar": cartão só depois que o Pix terminar
              return {
                status: 409,
                body: { ok: false, error: { code: "CONFLICT", message: "pix_em_dia" } },
              };
            }
            if (msg === "PRICE_NOT_FOUND") {
              return {
                status: 503,
                body: {
                  ok: false,
                  error: { code: "NOT_CONFIGURED", message: "price_not_registered" },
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
