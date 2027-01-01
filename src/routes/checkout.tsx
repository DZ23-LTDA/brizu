import { formatMoney } from "@/lib/comum/format";
import { AvisoPlanosNoApp } from "@/components/app-nativo/aviso-planos-no-app";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { buscaDoCheckout } from "@/lib/comum/buscas-das-rotas";

import { CreditCard, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  nomeComercial,
  valorCentavos,
  type CicloVendido,
  type PlanTier,
} from "@/lib/financeiro/billing/catalog";
import { createStripeCheckoutForPlan } from "@/lib/financeiro/stripe-checkout.functions";
import { privatePageMeta } from "@/lib/conteudo/seo";

export const Route = createFileRoute("/checkout")({
  validateSearch: (s) => buscaDoCheckout.parse(s),
  head: () => privatePageMeta("Checkout — Brizu"),
  component: CheckoutPage,
});

/**
 * Pagamento só pela Stripe (decisão da dona, 2026-11-27): o Checkout da Stripe
 * oferece cartão e Pix Automático na mesma tela.
 */
function CheckoutPage() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const stripeFn = useServerFn(createStripeCheckoutForPlan);

  const [plan, setPlan] = useState<PlanTier>("pro");
  const [cycle, setCycle] = useState<CicloVendido>("monthly");
  const [shopId, setShopId] = useState<string | null>(null);
  // dono de mais de uma empresa sem shop_id na URL: escolhe aqui mesmo qual assinar
  const [lojasDoDono, setLojasDoDono] = useState<Array<{ id: string; name: string }>>([]);
  const [bootstrapped, setBootstrapped] = useState(false);

  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    (async () => {
      const { data: userRes } = await supabase.auth.getUser();
      if (!userRes.user) {
        navigate({
          to: "/login",
          search: { redirect: window.location.pathname + window.location.search },
        });
        return;
      }
      // plano e ciclo vêm da URL (validados pelo buscaDoCheckout); as antigas chaves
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
    setSubmitting(true);
    try {
      const res = await stripeFn({ data: { plan, cycle, shop_id: shopId } });
      if (res.aviso) {
        // não é falha: a loja já tem plano pago por Pix em dia
        toast.info(res.aviso);
        setSubmitting(false);
        return;
      }
      if (res.falha === "indisponivel") {
        toast.error("O pagamento está indisponível agora. Tente de novo em instantes.");
        setSubmitting(false);
        return;
      }
      if (res.falha === "ja_assinado") {
        toast.info("Você já tem uma assinatura ativa. Gerencie em Plano e cobrança.");
        setSubmitting(false);
        return;
      }
      if (res.falha === "aguardando_pagamento") {
        toast.info(
          "Há um pagamento em andamento para esta empresa (no app do seu banco ou um Pix gerado). Conclua-o ou tente de novo mais tarde.",
        );
        setSubmitting(false);
        return;
      }
      if (res.falha === "tentar_de_novo") {
        toast.error("O pagamento está ocupado agora. Tente de novo em instantes.");
        setSubmitting(false);
        return;
      }
      if (res.falha === "ambigua" || !res.url) {
        // a resposta se perdeu: a sessão pode existir — tentar de novo devolve a mesma
        toast.error("Não conseguimos confirmar o pagamento. Tente de novo em instantes.");
        setSubmitting(false);
        return;
      }
      window.location.href = res.url;
    } catch {
      // erro de regra (permissão, plano, preço): sem código interno
      toast.error("Não foi possível iniciar o pagamento deste plano. Fale com o suporte.");
      setSubmitting(false);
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
      {/* no app nativo os planos não são vendidos (src/lib/infra/app-nativo.ts) */}
      <AvisoPlanosNoApp className="w-full max-w-lg" />
      <Card className="so-web w-full max-w-lg">
        <CardHeader>
          {/* o título da página: h1 de verdade, com a aparência do título de cartão (font-sans, 600, sem espaçamento extra) */}
          <h1 className="font-sans text-xl font-semibold leading-none tracking-tight">
            Assinar {nomeDoPlano} · {formatMoney(amount)}/
            {cycle === "monthly" ? "mês" : cycle === "sixMonth" ? "semestre" : "ano"}
          </h1>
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
          <div className="space-y-3">
            <h3 className="font-medium text-sm flex items-center gap-2">
              <CreditCard className="h-4 w-4" /> Cartão ou Pix
            </h3>
            <p className="text-xs text-muted-foreground">
              No Pix, você autoriza a renovação automática no app do seu banco.
            </p>
            <Button onClick={payWithStripe} disabled={submitting || !shopId} className="w-full">
              {submitting && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Pagar com cartão ou Pix
            </Button>
          </div>

          {!shopId && (
            <p className="text-xs text-destructive">
              Você precisa ter uma empresa cadastrada antes de assinar.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
