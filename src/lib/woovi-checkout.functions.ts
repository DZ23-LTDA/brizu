import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { PLANS, type PlanTier } from "@/lib/plans";

const createPlanPixSchema = z.object({
  plan: z.enum(["starter", "pro", "premium"]),
  cycle: z.enum(["monthly", "sixMonth", "yearly"]),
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
  cycle: "monthly" | "sixMonth" | "yearly";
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
  .inputValidator((d: unknown) => createPlanPixSchema.parse(d))
  .handler(async ({ data, context }): Promise<WooviPixResult> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const planCode = `${data.plan}_${data.cycle}`;

    const { data: shop, error: shopErr } = await supabaseAdmin
      .from("shops")
      .select("id, owner_id")
      .eq("id", data.shop_id)
      .maybeSingle();
    if (shopErr || !shop) throw new Error("Barbearia não encontrada.");
    if (shop.owner_id !== context.userId) throw new Error("Acesso negado a esta barbearia.");

    const nowIso = new Date().toISOString();
    const { data: pending } = await supabaseAdmin
      .from("pix_charges")
      .select("id, status, amount_cents, br_code, qr_code_image, expires_at")
      .eq("shop_id", data.shop_id)
      .eq("plan_code", planCode)
      .eq("status", "pending")
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (pending) {
      const row = pending as unknown as {
        id: string;
        status: string;
        amount_cents: number;
        br_code: string | null;
        qr_code_image: string | null;
        expires_at: string | null;
      };
      return {
        charge_id: row.id,
        status: row.status,
        amount_cents: row.amount_cents,
        br_code: row.br_code,
        qr_code_image: row.qr_code_image,
        expires_at: row.expires_at,
        plan: data.plan as PlanTier,
        cycle: data.cycle,
      };
    }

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
        throw new Error(`Plano ${PLANS[data.plan as PlanTier].name} não aceita Pix.`);
      }
      throw new Error("Não foi possível gerar o Pix. Tente novamente.");
    }
  });
