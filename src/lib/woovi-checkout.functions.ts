import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { ehPedidoDoApp } from "@/lib/app-nativo";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  CICLOS_VENDIDOS,
  TIERS,
  nomeComercial,
  type CicloVendido,
  type PlanTier,
} from "@/lib/billing/catalog";

const createPlanPixSchema = z.object({
  plan: z.enum(TIERS),
  cycle: z.enum(CICLOS_VENDIDOS),
  shop_id: z.string().uuid(),
});

export type WooviPixResult = {
  charge_id: string;
  status: string;
  amount_cents: number;
  br_code: string | null;
  qr_code_image: string | null;
  expires_at: string | null;
  plan: PlanTier;
  cycle: CicloVendido;
};

/**
 * Cobrança Pix de plano SaaS via Woovi/OpenPix — o provedor oficial de Pix.
 *
 * Substitui `createMisticPayPixForPlan`. Duas diferenças que valem registro:
 * a Woovi não pede CPF nem nome do pagador (a cobrança leva só
 * `correlationID` + `value`), então o checkout deixou de coletar esses dados;
 * e a persistência vai para `pix_charges`, não para `misticpay_transactions`.
 *
 * Reaproveita uma cobrança pendente e ainda válida do mesmo par
 * (loja, plano) em vez de emitir outra: clicar duas vezes em "Gerar Pix" não
 * pode gerar dois QR codes cobrando o mesmo plano.
 */
export const createWooviPixForPlan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => createPlanPixSchema.parse(d))
  .handler(async ({ data, context }): Promise<WooviPixResult> => {
    // Um meio por vez (decisão do dono, 2026-11-25): o Pix pela Woovi só vale
    // quando o checkout está no Woovi (CHECKOUT_GATEWAY=woovi). Com a Stripe
    // ligada (padrão), recusa — o cliente nunca paga pelos dois. Os Pix já
    // pagos continuam reconhecidos.
    // regra das lojas: o app nativo não vende planos (src/lib/app-nativo.ts)
    if (ehPedidoDoApp(getRequest().headers.get("user-agent"))) {
      throw new Error("Os planos não estão disponíveis no app.");
    }
    const { gatewayDoCheckout } = await import("@/lib/billing/checkout-gateway");
    if (gatewayDoCheckout() !== "woovi") {
      throw new Error(
        "Pagamento por Pix avulso indisponível. Use cartão ou Pix pela página de pagamento.",
      );
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const planCode = `${data.plan}_${data.cycle}`;

    const { data: shop, error: shopErr } = await supabaseAdmin
      .from("shops")
      .select("id, owner_id")
      .eq("id", data.shop_id)
      .maybeSingle();
    if (shopErr || !shop) throw new Error("Empresa não encontrada.");
    if (shop.owner_id !== context.userId) throw new Error("Acesso negado a esta empresa.");

    // o reaproveitamento do Pix pendente fica todo em createPixCharge
    const billing = await import("@/lib/quest/billing.server");
    try {
      const charge = await billing.createPixCharge(data.shop_id, planCode, crypto.randomUUID());
      return {
        charge_id: charge.chargeId,
        status: charge.status,
        amount_cents: charge.amountCents,
        br_code: charge.brCode,
        qr_code_image: charge.qrCodeImage,
        expires_at: charge.expiresAt,
        plan: data.plan as PlanTier,
        cycle: data.cycle,
      };
    } catch (e) {
      const msg = (e as Error).message;
      if (msg === "WOOVI_NOT_CONFIGURED") {
        throw new Error("Pix indisponível no momento: a integração Woovi não está configurada.");
      }
      if (msg === "INVALID_PLAN_CODE") {
        throw new Error(`Plano ${nomeComercial(data.plan as PlanTier)} não aceita Pix.`);
      }
      if (msg === "PIX_EM_DIA") {
        throw new Error(
          "Seu plano pago por Pix ainda está em dia. A renovação abre nos últimos 7 dias.",
        );
      }
      if (msg === "PIX_JA_PAGO") {
        throw new Error("Seu Pix já foi pago. O plano é ativado em instantes.");
      }
      if (msg === "WOOVI_CHARGE_INCERTO" || msg === "PIX_EM_CRIACAO") {
        throw new Error("Estamos confirmando o seu Pix. Tente de novo em instantes.");
      }
      if (msg === "OUTRO_MEIO_PENDENTE") {
        throw new Error(
          "Há outro pagamento em andamento para esta empresa. Conclua-o ou tente de novo mais tarde.",
        );
      }
      if (msg === "PIX_PENDENTE") {
        throw new Error(
          "Já existe um Pix de outro plano aguardando pagamento. Pague-o ou espere ele vencer.",
        );
      }
      throw new Error("Não foi possível gerar o Pix. Tente novamente.");
    }
  });
