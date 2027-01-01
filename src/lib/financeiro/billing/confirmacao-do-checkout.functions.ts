import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  ID_DE_SESSAO,
  type EstadoDaConfirmacao,
} from "@/lib/financeiro/billing/confirmacao-do-checkout";

const entrada = z.object({
  loja: z.string().uuid(),
  sessao: z.string().regex(ID_DE_SESSAO),
});

/**
 * Confere, no servidor, a sessão de checkout do plano que trouxe o navegador de
 * volta (TEC-11). A sessão vem do `success_url` (`{CHECKOUT_SESSION_ID}`), mas é
 * só uma pista: o estado vem da Stripe, e a sessão precisa ter sido aberta para
 * esta loja e por quem está logado (regra em `decidirConfirmacao`).
 *
 * Resposta `indisponivel` = não deu para perguntar à Stripe agora (sem chave,
 * rede, limite); a tela diz isso e tenta de novo, sem afirmar nada.
 */
export const confirmarCheckoutDoPlano = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => entrada.parse(d))
  .handler(async ({ data, context }): Promise<{ estado: EstadoDaConfirmacao | "indisponivel" }> => {
    const { ambienteStripe, createStripeClient } = await import("@/lib/financeiro/stripe.server");
    const { decidirConfirmacao } = await import("@/lib/financeiro/billing/confirmacao-do-checkout");
    const { logger } = await import("@/lib/infra/logger");
    // cada chamada consulta a Stripe: limite por usuário (a tela pergunta a cada 5 s)
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    const rl = await checkRateLimit(`checkout-retorno:${context.userId}`, 30, 60);
    if (!rl.allowed) return { estado: "indisponivel" };
    let sessao;
    try {
      const stripe = createStripeClient(ambienteStripe());
      sessao = await stripe.checkout.sessions.retrieve(data.sessao);
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      // sessão inexistente (ou de outra conta/ambiente): não é desta loja
      if (status === 404) return { estado: "nao_vinculado" };
      logger.warn("[checkout] não foi possível conferir a sessão de retorno", {
        loja: data.loja,
        status: status ?? null,
      });
      return { estado: "indisponivel" };
    }
    return {
      estado: decidirConfirmacao(
        {
          status: sessao.status ?? null,
          payment_status: sessao.payment_status ?? null,
          client_reference_id: sessao.client_reference_id ?? null,
          metadata: (sessao.metadata as Record<string, string> | null) ?? null,
          created: typeof sessao.created === "number" ? sessao.created : null,
        },
        { loja: data.loja, usuario: context.userId },
      ),
    };
  });
