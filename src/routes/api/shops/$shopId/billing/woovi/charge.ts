/**
 * Contrato WOOVI (§16):
 *   POST /api/shops/:shopId/billing/woovi/charge
 * Idempotency-Key obrigatória — mesma chave devolve a mesma charge (nunca
 * cobra duas vezes). correlationID único por (tenant, plano, chave).
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  assertShopOwner,
  badRequest,
  requireApiAuth,
  requireIdempotencyKey,
  storeIdempotentResponse,
  withApiError,
} from "@/lib/quest/auth-api.server";

export const Route = createFileRoute("/api/shops/$shopId/billing/woovi/charge")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertShopOwner(ctx, params.shopId);

        const body = await request.json().catch(() => null);
        const parsed = z.object({ planCode: z.string().min(3).max(64) }).safeParse(body);
        if (!parsed.success) throw badRequest("invalid_plan_code");

        // Idempotência obrigatória aqui: evita cobrança PIX duplicada.
        const idem = await requireIdempotencyKey(ctx, request, `billing:woovi:${params.shopId}`);
        if (idem.replay) return Response.json(idem.replay.body, { status: idem.replay.status });

        const billing = await import("@/lib/quest/billing.server");
        let result: { status: number; body: unknown };
        try {
          const charge = await billing.createPixCharge(
            params.shopId,
            parsed.data.planCode,
            idem.key,
          );
          result = { status: 200, body: { ok: true, data: charge } };
        } catch (e) {
          const msg = (e as Error).message;
          if (msg === "WOOVI_NOT_CONFIGURED") {
            result = {
              status: 503,
              body: { ok: false, error: { code: "NOT_CONFIGURED", message: "woovi_env_missing" } },
            };
          } else if (msg === "INVALID_PLAN_CODE") {
            result = {
              status: 400,
              body: { ok: false, error: { code: "INVALID_REQUEST", message: "invalid_plan_code" } },
            };
          } else {
            throw e;
          }
        }
        await storeIdempotentResponse(ctx, idem.key, result.status, result.body);
        return Response.json(result.body, { status: result.status });
      }),
    },
  },
});
