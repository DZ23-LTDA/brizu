/**
 * Contrato PAYMENTS (frontend congelado ad517db7):
 *   GET  /api/shops/:shopId/payments/settings
 *   PATCH /api/shops/:shopId/payments/settings   (idempotente)
 * Status de provedor (stripeStatus/wooviStatus) nunca é alterável pelo browser.
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  apiOk,
  assertShopOwner,
  badRequest,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/quest/auth-api.server";

const patchSchema = z.object({
  cardEnabled: z.boolean().optional(),
  pixEnabled: z.boolean().optional(),
  payAtVenueEnabled: z.boolean().optional(),
  policyType: z.enum(["NONE", "FULL", "DEPOSIT"]).optional(),
  depositType: z.enum(["PERCENTAGE", "FIXED"]).nullable().optional(),
  depositValue: z.number().positive().max(1_000_000).nullable().optional(),
  /*
   * Chave Pix da barbearia: entra em claro, é gravada CIFRADA e nunca volta ao
   * navegador (a resposta traz só os 4 últimos). É para ela que o dinheiro vai —
   * digitar errado manda o faturamento para a conta de outro.
   */
  pixKey: z.string().trim().min(5).max(140).optional(),
});

export const Route = createFileRoute("/api/shops/$shopId/payments/settings")({
  server: {
    handlers: {
      GET: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        // OWNER-only, e não por gosto: a RLS de customer_payments e
        // tenant_payment_accounts é `is_shop_owner(...)` desde a quest252. Como
        // estas funções leem por service_role (que ignora RLS), autorizar por
        // membresia aqui CONTORNAVA a política que o banco já decidiu — um
        // profissional lia o livro de recebimentos inteiro e chegava a CRIAR a
        // connected account e a subconta do salão.
        await assertShopOwner(ctx, params.shopId);

        const payments = await import("@/lib/quest/payments.server");
        return apiOk(await payments.getPaymentSettings(params.shopId));
      }),
      PATCH: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        // Mutação de recebimento (política de sinal, cartão/pix) é do DONO. Era a única
        // rota mutante de /api/shops/:shopId/** gated em membro; o Beleza já usa owner.
        await assertShopOwner(ctx, params.shopId);

        const body = await request.json().catch(() => null);
        const parsed = patchSchema.safeParse(body);
        if (!parsed.success) throw badRequest("invalid_settings_patch");
        if (
          parsed.data.policyType === "DEPOSIT" &&
          (parsed.data.depositType == null || parsed.data.depositValue == null)
        ) {
          throw badRequest("deposit_requires_type_and_value");
        }

        return withIdempotency(ctx, request, `payments:settings:${params.shopId}`, async () => {
          const payments = await import("@/lib/quest/payments.server");
          const settings = await payments.updatePaymentSettings(params.shopId, parsed.data);
          return { status: 200, body: { ok: true, data: settings } };
        });
      }),
    },
  },
});
