/**
 * Contrato WOOVI (§16):
 *   POST /api/shops/:shopId/billing/woovi/charge
 * Idempotency-Key obrigatória — mesma chave devolve a mesma charge (nunca
 * cobra duas vezes). correlationID único por (tenant, plano, chave).
 */
import { recusarCompraDePlanoNoApp } from "@/lib/quest/compra-no-app.server";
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
        // regra das lojas: o app nativo não vende planos (src/lib/app-nativo.ts)
        recusarCompraDePlanoNoApp(request);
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
          if (msg === "GATEWAY_INATIVO") {
            // a Stripe é o meio ativo: recusa sem guardar a resposta (a chave
            // volta a valer se o checkout for trocado para a Woovi)
            return Response.json(
              {
                ok: false,
                error: { code: "GATEWAY_INACTIVE", message: "checkout_gateway_is_stripe" },
              },
              { status: 409 },
            );
          }
          if (
            msg === "WOOVI_CHARGE_INCERTO" ||
            msg === "PIX_EM_CRIACAO" ||
            msg === "PIX_STATUS_UNAVAILABLE"
          ) {
            return Response.json(
              { ok: false, error: { code: "RETRY", message: "pix_state_uncertain" } },
              { status: 503 },
            );
          }
          if (msg === "PIX_EM_DIA") {
            return Response.json(
              { ok: false, error: { code: "ALREADY_PAID", message: "pix_plan_still_active" } },
              { status: 409 },
            );
          }
          if (msg === "PIX_JA_PAGO") {
            return Response.json(
              { ok: false, error: { code: "ALREADY_PAID", message: "pix_already_paid" } },
              { status: 409 },
            );
          }
          if (msg === "OUTRO_MEIO_PENDENTE" || msg === "PIX_PENDENTE") {
            // outro pagamento ainda pode ser concluído: espera (não guarda a
            // resposta — a mesma chave vale depois que ele terminar)
            return Response.json(
              {
                ok: false,
                error: {
                  code: "PAYMENT_PENDING",
                  message:
                    msg === "PIX_PENDENTE" ? "pix_pending_other_plan" : "other_gateway_pending",
                },
              },
              { status: 409 },
            );
          }
          if (msg === "WOOVI_NOT_CONFIGURED") {
            // configuração ausente no servidor: não guarda a resposta (depois de
            // configurar, a mesma chave tem de gerar o Pix, não repetir o 503)
            return Response.json(
              { ok: false, error: { code: "NOT_CONFIGURED", message: "woovi_env_missing" } },
              { status: 503 },
            );
          }
          if (msg === "INVALID_PLAN_CODE") {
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
