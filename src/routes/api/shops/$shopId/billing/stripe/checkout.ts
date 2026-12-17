/**
 * Contrato BILLING (§15):
 *   POST /api/shops/:shopId/billing/stripe/checkout
 * Idempotente. Status de assinatura só muda via webhook assinado.
 *
 * Só ADAPTA: a decisão (posse, ambiente, Pix, assinatura em vigor, catálogo,
 * lista branca e valor) é do serviço único `abrirCheckoutDoPlano`
 * (src/lib/financeiro/billing/checkout-do-plano.server.ts), o mesmo da tela /checkout.
 */
import { recusarCompraDePlanoNoApp } from "@/lib/financeiro/compra-no-app.server";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  assertShopOwner,
  badRequest,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/conta/auth-api.server";

export const Route = createFileRoute("/api/shops/$shopId/billing/stripe/checkout")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        // regra das lojas: o app nativo não vende planos (src/lib/infra/app-nativo.ts)
        recusarCompraDePlanoNoApp(request);
        const ctx = await requireApiAuth(request);
        await assertShopOwner(ctx, params.shopId);

        const body = await request
          .clone()
          .json()
          .catch(() => null);
        const parsed = z.object({ planCode: z.string().min(3).max(64) }).safeParse(body);
        if (!parsed.success) throw badRequest("invalid_plan_code");

        // o plano entra no escopo da chave: a mesma Idempotency-Key com OUTRO plano
        // é outro pedido (antes devolvia o checkout do primeiro plano, com outro preço)
        const escopo = `billing:checkout:${params.shopId}:${parsed.data.planCode}`;
        // Compatibilidade com chaves gravadas antes desta mudança (escopo sem o
        // plano, guardadas por até 7 dias): sem como saber o plano daquele pedido,
        // a mesma chave recusa em vez de abrir outro checkout. Pode sair depois
        // de 7 dias do deploy.
        const chaveHttp = request.headers.get("idempotency-key")?.trim();
        if (chaveHttp) {
          const { data: antiga, error: erroAntiga } = await ctx.admin
            .from("idempotency_keys")
            .select("key")
            .eq("key", `billing:checkout:${params.shopId}:${chaveHttp}`)
            // só chave ainda válida (7 dias): expirada ou abandonada não bloqueia nada
            .gt("expires_at", new Date().toISOString())
            .maybeSingle();
          if (erroAntiga) {
            return Response.json(
              { ok: false, error: { code: "RETRY", message: "idempotency_unavailable" } },
              { status: 503 },
            );
          }
          if (antiga) {
            return Response.json(
              { ok: false, error: { code: "CONFLICT", message: "idempotency_key_reused" } },
              { status: 409 },
            );
          }
        }
        return withIdempotency(ctx, request, escopo, async () => {
          const billing = await import("@/lib/financeiro/billing.server");
          try {
            const result = await billing.createStripeCheckout(
              params.shopId,
              parsed.data.planCode,
              ctx.userId,
            );
            return { status: 200, body: { ok: true, data: result } };
          } catch (e) {
            const msg = (e as Error).message;
            // o serviço confere a posse de novo (um jeito só); não é a dona = 403
            if (msg === "FORBIDDEN") {
              return {
                status: 403,
                body: { ok: false, error: { code: "FORBIDDEN", message: "forbidden" } },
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
            // configuração ERRADA (ambiente inválido/ambíguo), não ausência: código
            // próprio, para nada tratar como "indisponível" e oferecer outro meio
            if (msg === "STRIPE_CONFIG_INVALID") {
              return {
                // 500, não 503: não é passageiro (nada deve tentar de novo sozinho)
                status: 500,
                body: {
                  ok: false,
                  error: { code: "CONFIG_INVALID", message: "stripe_config_invalid" },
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
            // preço do catálogo inexistente ou inativo na Stripe: configuração
            // errada, com o MESMO status do caminho da tela (500), nunca
            // "indisponível". Passageira na idempotência: depois de cadastrar o
            // preço, a mesma chave reavalia.
            if (msg === "PRICE_NOT_FOUND") {
              return {
                status: 500,
                body: {
                  ok: false,
                  error: { code: "CONFIG_INVALID", message: "price_not_registered" },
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
