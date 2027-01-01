import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type FaturasAnteriores = {
  faturas: { id: string; quando: string; valorCentavos: number; pdf: string | null }[];
  /** há assinatura antiga, mas a Stripe não respondeu */
  falhou: boolean;
  /** há fatura que não pode ser mostrada aqui: o cadastro também tem dados de outra pessoa */
  comOSuporte: boolean;
  /** há faturas além das mostradas */
  incompleta: boolean;
};

/** Faturas pagas das assinaturas que a pessoa logada contratou em estabelecimentos que já não são dela. */
export const faturasAnteriores = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<FaturasAnteriores> => {
    const { ambienteStripe } = await import("@/lib/financeiro/stripe.server");
    const { lerFaturasAnteriores } =
      await import("@/lib/financeiro/billing/faturas-anteriores.server");
    return lerFaturasAnteriores(context.userId, ambienteStripe());
  });
