/**
 * Contrato BILLING (§15):
 *   POST /api/shops/:shopId/billing/stripe/checkout
 * Idempotente. Status de assinatura só muda via webhook assinado.
 */
import { recusarCompraDePlanoNoApp } from "@/lib/quest/compra-no-app.server";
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
        // regra das lojas: o app nativo não vende planos (src/lib/app-nativo.ts)
        recusarCompraDePlanoNoApp(request);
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
            if (msg === "PIX_STATUS_UNAVAILABLE") {
              return {
                status: 503,
                body: { ok: false, error: { code: "RETRY", message: "payment_state_unavailable" } },
                transitoria: true as const,
              };
            }
            if (msg === "GATEWAY_INATIVO") {
              // configuração (outro meio ativo): não é falha passageira; não
              // guarda a resposta para a chave valer se o meio for religado
              return {
                status: 409,
                body: {
                  ok: false,
                  error: { code: "GATEWAY_INACTIVE", message: "checkout_gateway_is_woovi" },
                },
                transitoria: true as const,
              };
            }
            if (msg === "STRIPE_NOT_CONFIGURED") {
              return {
                status: 503,
                body: {
                  ok: false,
                  error: { code: "NOT_CONFIGURED", message: "stripe_env_missing" },
                },
                transitoria: true as const,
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
            if (
              msg === "CHECKOUT_RESPOSTA_PERDIDA" ||
              msg === "CHECKOUT_TENTAR_DE_NOVO" ||
              msg === "CHECKOUT_INTENCAO_INDISPONIVEL"
            ) {
              // a sessão pode existir: o cliente tenta de novo (mesma sessão)
              return {
                status: 503,
                body: { ok: false, error: { code: "RETRY", message: "checkout_response_lost" } },
                // passageira: não fica gravada na idempotência (a nova tentativa
                // com a mesma chave HTTP volta a executar e reaproveita a sessão)
                transitoria: true as const,
              };
            }
            if (
              msg === "PRICE_MISMATCH" ||
              msg === "CICLO_DESCONHECIDO" ||
              msg === "VALOR_DO_PLANO_INVALIDO"
            ) {
              // Estados que mudam sem a chave mudar (catálogo corrigido, assinatura
              // cancelada, Pix vencido, preço cadastrado) e sem efeito colateral:
              // não ficam gravados na idempotência — repetir a chave reavalia.
              return {
                status: 409,
                body: { ok: false, error: { code: "CONFLICT", message: "price_mismatch" } },
                transitoria: true as const,
              };
            }
            if (msg === "CHECKOUT_AGUARDANDO_PAGAMENTO") {
              return {
                status: 409,
                body: { ok: false, error: { code: "CONFLICT", message: "payment_pending" } },
                transitoria: true as const,
              };
            }
            if (msg === "CHECKOUT_JA_ASSINADO") {
              return {
                status: 409,
                body: { ok: false, error: { code: "CONFLICT", message: "already_subscribed" } },
                transitoria: true as const,
              };
            }
            if (msg === "PIX_EM_DIA") {
              // "Pix vale até acabar": cartão só depois que o Pix terminar
              return {
                status: 409,
                body: { ok: false, error: { code: "CONFLICT", message: "pix_em_dia" } },
                transitoria: true as const,
              };
            }
            if (msg === "PRICE_NOT_FOUND") {
              return {
                status: 503,
                body: {
                  ok: false,
                  error: { code: "NOT_CONFIGURED", message: "price_not_registered" },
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
