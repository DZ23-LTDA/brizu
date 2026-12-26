import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { ehPedidoDoApp } from "@/lib/infra/app-nativo";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { CICLOS_VENDIDOS, TIERS } from "@/lib/financeiro/billing/catalog";

const inputSchema = z.object({
  plan: z.enum(TIERS),
  // O site oferece mensal, semestral e anual — os três existem no catálogo Stripe.
  cycle: z.enum(CICLOS_VENDIDOS),

  shop_id: z.string().uuid(),
});

/**
 * Checkout da tela /checkout. Só ADAPTA: quem decide se e quanto se cobra é o
 * serviço único `abrirCheckoutDoPlano` (src/lib/financeiro/billing/checkout-do-plano.server.ts),
 * o mesmo do contrato HTTP. Lá ficam a posse (só a dona da loja,
 * `is_shop_primary_owner`), o ambiente da Stripe, Pix e assinatura em vigor, o
 * preço do catálogo, a lista branca e a conferência de valor. O navegador só
 * escolhe plano e ciclo; nunca o preço nem o valor.
 *
 * Devolve `url` para redirecionar, ou `aviso` (Pix pago em dia: não é falha e o
 * front NÃO oferece outro meio), ou `falha`. Erro de regra (não é dona,
 * configuração errada, preço inexistente ou divergente) sobe como erro.
 */
export const createStripeCheckoutForPlan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => inputSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { abrirCheckoutDoPlano, avisoDePixEmDia } =
      await import("@/lib/financeiro/billing/checkout-do-plano.server");
    const r = await abrirCheckoutDoPlano({
      shopId: data.shop_id,
      userId: context.userId,
      tier: data.plan,
      ciclo: data.cycle,
      caminho: "app",
      // regra das lojas: o app nativo não vende planos (src/lib/infra/app-nativo.ts)
      doAppNativo: ehPedidoDoApp(getRequest().headers.get("user-agent")),
    });
    const nada = { url: null, id: null, aviso: null } as const;
    switch (r.tipo) {
      case "ok":
        return { url: r.url, id: r.id, aviso: null, falha: null };
      case "pix_em_dia":
        return { url: null, id: null, aviso: avisoDePixEmDia(r.ate), falha: null };
      case "proibido":
        throw new Error("forbidden");
      // configuração ERRADA nunca é "indisponível" (liberaria outro meio)
      case "config_invalida":
        throw new Error("STRIPE_CONFIG_INVALID");
      case "preco_inexistente":
        throw new Error("PRICE_NOT_FOUND");
      case "preco_divergente":
        throw new Error(r.detalhe);
      case "app_nativo":
        return { ...nada, falha: "indisponivel" as const };
      default:
        // indisponivel (só sem chave), tentar_de_novo, ambigua, ja_assinado,
        // aguardando_pagamento
        return { ...nada, falha: r.tipo };
    }
  });
