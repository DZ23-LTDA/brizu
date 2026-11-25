import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";

import { CreditCard, Loader2, QrCode } from "lucide-react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { PLANS, type PlanTier } from "@/lib/plans";
import { createStripeCheckoutForPlan } from "@/lib/stripe-checkout.functions";
import { createWooviPixForPlan } from "@/lib/woovi-checkout.functions";
import { privatePageMeta } from "@/lib/seo";

const searchSchema = z.object({
  plan: z.enum(["starter", "pro", "premium"]).optional(),
  cycle: z.enum(["monthly", "sixMonth", "yearly"]).optional(),
  shop_id: z.string().uuid().optional(),
});

export const Route = createFileRoute("/checkout")({
  validateSearch: (s) => searchSchema.parse(s),
  head: () => privatePageMeta("Checkout — Brizu"),
  component: CheckoutPage,
});

type PixResult = {
  charge_id: string;
  qr_code_image: string | null;
  br_code: string | null;
  amount_cents: number;
};

function CheckoutPage() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const stripeFn = useServerFn(createStripeCheckoutForPlan);
  const pixFn = useServerFn(createWooviPixForPlan);

  const [plan, setPlan] = useState<PlanTier>("pro");
  const [cycle, setCycle] = useState<"monthly" | "sixMonth" | "yearly">("monthly");
  const [shopId, setShopId] = useState<string | null>(null);
  const [bootstrapped, setBootstrapped] = useState(false);

  const [submitting, setSubmitting] = useState<"stripe" | "pix" | null>(null);
  const [pixResult, setPixResult] = useState<PixResult | null>(null);

  useEffect(() => {
    (async () => {
      const { data: userRes } = await supabase.auth.getUser();
      if (!userRes.user) {
        navigate({
          to: "/login",
          search: { redirect: window.location.pathname + window.location.search } as never,
        });
        return;
      }
      const p = (search.plan ??
        (sessionStorage.getItem("selected_plan") as PlanTier | null) ??
        "pro") as PlanTier;
      const c =
        search.cycle ??
        (sessionStorage.getItem("selected_cycle") as "monthly" | "sixMonth" | "yearly" | null) ??
        "monthly";
      let sid = search.shop_id ?? sessionStorage.getItem("selected_shop_id") ?? null;
      if (!sid) {
        const { data: myShopId } = await supabase.rpc("get_my_shop_id");
        if (myShopId) sid = myShopId;
      }
      setPlan(p);
      setCycle(c);
      setShopId(sid);
      setBootstrapped(true);
    })();
  }, [navigate, search.plan, search.cycle, search.shop_id]);

  const planDef = PLANS[plan];
  const amount =
    cycle === "monthly"
      ? planDef.monthlyAmount
      : cycle === "sixMonth"
        ? planDef.sixMonthAmount
        : planDef.yearlyAmount;

  async function payWithStripe() {
    if (!shopId) return toast.error("Crie sua empresa antes de assinar.");
    setSubmitting("stripe");
    try {
      const res = await stripeFn({ data: { plan, cycle, shop_id: shopId } });
      if (!res.url) throw new Error("Stripe não retornou URL de checkout.");
      window.location.href = res.url;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro ao iniciar checkout Stripe");
      setSubmitting(null);
    }
  }

  async function payWithPix() {
    if (!shopId) return toast.error("Crie sua empresa antes de assinar.");
    setSubmitting("pix");
    try {
      const res = await pixFn({ data: { plan, cycle, shop_id: shopId } });
      setPixResult({
        charge_id: res.charge_id,
        qr_code_image: res.qr_code_image,
        br_code: res.br_code,
        amount_cents: res.amount_cents,
      });
      toast.success("Pix gerado! Aguardando pagamento.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro ao gerar Pix");
    } finally {
      setSubmitting(null);
    }
  }

  if (!bootstrapped) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-background">
      <Card className="w-full max-w-lg">
        <CardHeader>
          <CardTitle className="text-xl">
            Assinar {planDef.name} · R$ {amount.toFixed(2)}/
            {cycle === "monthly" ? "mês" : cycle === "sixMonth" ? "semestre" : "ano"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          {pixResult ? (
            <div className="space-y-3 text-center">
              <p className="text-sm text-muted-foreground">
                Escaneie o QR code abaixo ou copie o código Pix. A ativação é automática após a
                confirmação.
              </p>
              {pixResult.qr_code_image && (
                <img
                  src={pixResult.qr_code_image}
                  alt="QR Code Pix"
                  className="mx-auto w-56 h-56"
                />
              )}
              {pixResult.br_code && (
                <div className="space-y-2">
                  <Label>Copia e cola</Label>
                  <textarea
                    readOnly
                    className="w-full text-xs p-2 border rounded font-mono"
                    rows={3}
                    value={pixResult.br_code}
                    onClick={(e) => (e.target as HTMLTextAreaElement).select()}
                  />
                </div>
              )}
              <Button variant="outline" onClick={() => setPixResult(null)} className="w-full">
                Gerar outro / mudar método
              </Button>
            </div>
          ) : (
            <>
              <div className="space-y-3">
                <h3 className="font-medium text-sm flex items-center gap-2">
                  <CreditCard className="h-4 w-4" /> Cartão (Stripe)
                </h3>
                <Button
                  onClick={payWithStripe}
                  disabled={submitting !== null || !shopId}
                  className="w-full"
                >
                  {submitting === "stripe" && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                  Pagar com cartão
                </Button>
              </div>

              <div className="border-t border-border pt-4 space-y-3">
                <h3 className="font-medium text-sm flex items-center gap-2">
                  <QrCode className="h-4 w-4" /> Pix (Woovi)
                </h3>
                <div className="grid gap-3">
                  <Button
                    onClick={payWithPix}
                    variant="outline"
                    disabled={submitting !== null || !shopId}
                    className="w-full"
                  >
                    {submitting === "pix" && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                    Gerar Pix
                  </Button>
                </div>
              </div>

              {!shopId && (
                <p className="text-xs text-destructive">
                  Você precisa ter uma empresa cadastrada antes de assinar.
                </p>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
