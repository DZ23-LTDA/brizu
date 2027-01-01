import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { CobrancaDaLoja } from "@/lib/financeiro/billing/cartao-e-faturas";

const entrada = z.object({ loja: z.string().uuid() });

/** Situação da cobrança do plano (Minha Assinatura). Só a dona principal recebe a situação. */
export const cobrancaDaLoja = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => entrada.parse(d))
  .handler(async ({ data, context }): Promise<CobrancaDaLoja> => {
    const { ambienteStripe } = await import("@/lib/financeiro/stripe.server");
    const { lerCobrancaDaLoja } = await import("@/lib/financeiro/billing/cartao-e-faturas.server");
    const { logger } = await import("@/lib/infra/logger");
    try {
      return await lerCobrancaDaLoja(data.loja, context.userId, ambienteStripe());
    } catch (e) {
      logger.error("[billing] situação da cobrança não lida", e, { loja: data.loja });
      throw new Error("COBRANCA_INDISPONIVEL", { cause: e });
    }
  });
