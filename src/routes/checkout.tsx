import { formatMoney } from "@/lib/format";
import { AvisoPlanosNoApp } from "@/components/app-nativo/aviso-planos-no-app";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

import { CreditCard, Loader2, QrCode } from "lucide-react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  CICLOS_VENDIDOS,
  TIERS,
  nomeComercial,
  valorCentavos,
  type CicloVendido,
  type PlanTier,
} from "@/lib/billing/catalog";
import { createStripeCheckoutForPlan, getCheckoutGateway } from "@/lib/stripe-checkout.functions";
import { createWooviPixForPlan } from "@/lib/woovi-checkout.functions";
import { privatePageMeta } from "@/lib/seo";

const searchSchema = z.object({
  plan: z.enum(TIERS).optional(),
  cycle: z.enum(CICLOS_VENDIDOS).optional(),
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

/**
 * Um meio de pagamento por vez (decisão do dono, 2026-11-25): Stripe (cartão +
 * Pix Automático) por padrão; Pix pela Woovi só quando a Stripe for desligada
 * (CHECKOUT_GATEWAY=woovi). O servidor confere o mesmo — nunca os dois juntos.
 */
function CheckoutPage() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const stripeFn = useServerFn(createStripeCheckoutForPlan);
  const pixFn = useServerFn(createWooviPixForPlan);
  const gatewayFn = useServerFn(getCheckoutGateway);
  // em ref: o efeito de abertura só roda quando o pedido (plano, ciclo, loja)
  // muda — não a cada render em que a função do servidor ganha outra referência
  const gatewayRef = useRef(gatewayFn);
  gatewayRef.current = gatewayFn;

  const [plan, setPlan] = useState<PlanTier>("pro");
  const [cycle, setCycle] = useState<CicloVendido>("monthly");
  const [shopId, setShopId] = useState<string | null>(null);
  // dono de mais de uma empresa sem shop_id na URL: escolhe aqui mesmo qual assinar
  const [lojasDoDono, setLojasDoDono] = useState<Array<{ id: string; name: string }>>([]);
  const [gateway, setGateway] = useState<"stripe" | "woovi">("stripe");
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
      // plano e ciclo vêm da URL (validados pelo searchSchema); as antigas chaves
      // selected_* do sessionStorage nunca eram gravadas por nenhuma tela
      const p: PlanTier = search.plan ?? "pro";
      const c: CicloVendido = search.cycle ?? "monthly";
      let sid = search.shop_id ?? null;
      if (!sid) {
        // só o dono principal paga (o servidor confere); sem shop_id na URL, a loja
        // só é deduzida se ele for dono de UMA — com mais de uma, escolhe antes
        // (antes valia a mais antiga, que podia não ser a que ele queria assinar)
        const { data: lojas, error: erroLojas } = await supabase
          .from("shops")
          .select("id, name")
          .eq("owner_id", userRes.user.id)
          .order("created_at", { ascending: true });
        if (erroLojas) {
          toast.error("Não foi possível carregar suas empresas. Recarregue a página.");
          return;
        }
        const minhas = (lojas ?? []) as Array<{ id: string; name: string }>;
        if (minhas.length > 1) setLojasDoDono(minhas);
        else sid = minhas[0]?.id ?? null;
      }
      try {
        const g = await gatewayRef.current();
        setGateway(g.gateway);
      } catch {
        // sem resposta: fica no padrão (Stripe); o servidor recusa se não for o ativo
      }
      setPlan(p);
      setCycle(c);
      setShopId(sid);
      setBootstrapped(true);
    })();
  }, [navigate, search.plan, search.cycle, search.shop_id]);

  // valor e nome do catálogo único (o mesmo que o servidor cobra)
  const amount = valorCentavos(plan, cycle) / 100;
  const nomeDoPlano = nomeComercial(plan);

  async function payWithStripe() {
    if (!shopId)
      return toast.error(
        lojasDoDono.length > 1
          ? "Escolha a empresa que vai assinar."
          : "Crie sua empresa antes de assinar.",
      );
    setSubmitting("stripe");
    try {
      const res = await stripeFn({ data: { plan, cycle, shop_id: shopId } });
      if (res.aviso) {
        // não é falha: a loja já tem plano pago por Pix em dia
        toast.info(res.aviso);
        setSubmitting(null);
        return;
      }
      if (res.falha === "indisponivel") {
        toast.error("O pagamento está indisponível agora. Tente de novo em instantes.");
        setSubmitting(null);
        return;
      }
      if (res.falha === "ja_assinado") {
        toast.info("Você já tem uma assinatura ativa. Gerencie em Plano e cobrança.");
        setSubmitting(null);
        return;
      }
      if (res.falha === "aguardando_pagamento") {
        toast.info(
          "Há um pagamento em andamento para esta empresa (no app do seu banco ou um Pix gerado). Conclua-o ou tente de novo mais tarde.",
        );
        setSubmitting(null);
        return;
      }
      if (res.falha === "tentar_de_novo") {
        toast.error("O pagamento está ocupado agora. Tente de novo em instantes.");
        setSubmitting(null);
        return;
      }
      if (res.falha === "ambigua" || !res.url) {
        // a resposta se perdeu: a sessão pode existir — tentar de novo devolve a mesma
        toast.error("Não conseguimos confirmar o pagamento. Tente de novo em instantes.");
        setSubmitting(null);
        return;
      }
      window.location.href = res.url;
    } catch {
      // erro de regra (permissão, plano, preço): sem código interno
      toast.error("Não foi possível iniciar o pagamento deste plano. Fale com o suporte.");
      setSubmitting(null);
    }
  }

  async function payWithPix() {
    if (!shopId)
      return toast.error(
        lojasDoDono.length > 1
          ? "Escolha a empresa que vai assinar."
          : "Crie sua empresa antes de assinar.",
      );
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
      {/* no app nativo os planos não são vendidos (src/lib/app-nativo.ts) */}
      <AvisoPlanosNoApp className="w-full max-w-lg" />
      <Card className="so-web w-full max-w-lg">
        <CardHeader>
          <CardTitle className="text-xl">
            Assinar {nomeDoPlano} · {formatMoney(amount)}/
            {cycle === "monthly" ? "mês" : cycle === "sixMonth" ? "semestre" : "ano"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          {lojasDoDono.length > 1 && (
            <div className="space-y-2">
              <Label htmlFor="empresa-assinatura">Empresa que vai assinar</Label>
              <select
                id="empresa-assinatura"
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={shopId ?? ""}
                onChange={(e) => setShopId(e.target.value || null)}
              >
                <option value="">Escolha a empresa</option>
                {lojasDoDono.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {gateway === "woovi" && pixResult ? (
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
                Gerar outro Pix
              </Button>
            </div>
          ) : (
            <>
              {gateway === "stripe" ? (
                <div className="space-y-3">
                  <h3 className="font-medium text-sm flex items-center gap-2">
                    <CreditCard className="h-4 w-4" /> Cartão ou Pix
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    No Pix, você autoriza a renovação automática no app do seu banco.
                  </p>
                  <Button
                    onClick={payWithStripe}
                    disabled={submitting !== null || !shopId}
                    className="w-full"
                  >
                    {submitting === "stripe" && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                    Pagar com cartão ou Pix
                  </Button>
                </div>
              ) : (
                <div className="space-y-3">
                  <h3 className="font-medium text-sm flex items-center gap-2">
                    <QrCode className="h-4 w-4" /> Pix
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Pagamento do período escolhido. A ativação é automática após a confirmação.
                  </p>
                  <Button
                    onClick={payWithPix}
                    disabled={submitting !== null || !shopId}
                    className="w-full"
                  >
                    {submitting === "pix" && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                    Gerar Pix
                  </Button>
                </div>
              )}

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
