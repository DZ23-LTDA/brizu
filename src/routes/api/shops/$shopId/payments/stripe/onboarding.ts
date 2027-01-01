/**
 * Contrato PAYMENTS (frontend congelado ad517db7):
 *   POST /api/shops/:shopId/payments/stripe/onboarding
 * Stripe Connect: connected account por tenant. O backend decide conta e
 * parâmetros; sem credenciais reais da plataforma a rota falha fechado (503).
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  ApiError,
  apiOk,
  assertConfirmacao,
  assertShopOwner,
  requireApiAuth,
  withApiError,
} from "@/lib/conta/auth-api.server";
import { AVISO_RESGATE_EM_ANDAMENTO } from "@/lib/conta/aviso-de-resgate";

export const Route = createFileRoute("/api/shops/$shopId/payments/stripe/onboarding")({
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
        // é a conta que recebe o dinheiro: sessão esquecida aberta não basta
        await assertConfirmacao(ctx);
        // dentro da Stripe a pessoa troca o banco sem passar pelo nosso: com resgate de conta aberto, a porta nem abre
        const { data: travado, error } = await ctx.supabase.rpc("brizu_loja_em_resgate", {
          _shop_id: params.shopId,
        });
        if (error) throw new ApiError(503, "AUTH_UNAVAILABLE", "auth_unavailable");
        if (travado) throw new ApiError(403, "RESGATE_EM_ANDAMENTO", AVISO_RESGATE_EM_ANDAMENTO);

        const shop = await ctx.supabase
          .from("shops")
          .select("name")
          .eq("id", params.shopId)
          .maybeSingle();

        const payments = await import("@/lib/financeiro/payments.server");
        const result = await payments.stripeConnectOnboarding(
          params.shopId,
          (shop.data?.name as string | undefined) ?? "Estabelecimento Brizu",
        );
        return apiOk(result);
      }),
    },
  },
});
