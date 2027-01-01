import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type SituacaoDaCobranca =
  | "paga"
  | "em_aberto"
  | "recusada"
  | "cancelada"
  | "devolvida"
  | "devolvida_em_parte";

export type CobrancaDoPlano = {
  id: string;
  quando: string;
  valorCentavos: number;
  moeda: string;
  situacao: SituacaoDaCobranca;
  /** página da fatura no provedor */
  link: string | null;
};

export type CobrancasDoPlano =
  /** quem pediu não contratou o plano desta empresa: nenhuma fatura sai */
  { situacao: "so_quem_contratou" } | { situacao: "ok"; cobrancas: CobrancaDoPlano[] };

const entrada = z.object({ loja: z.string().uuid() });

/** Faturas do cartão que a própria pessoa contratou para esta empresa (Histórico Recente). */
export const cobrancasDoPlano = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => entrada.parse(d))
  .handler(async ({ data, context }): Promise<CobrancasDoPlano> => {
    const { ambienteStripe } = await import("@/lib/financeiro/stripe.server");
    const { lerCobrancasDoPlano } =
      await import("@/lib/financeiro/billing/cobrancas-do-plano.server");
    const { logger } = await import("@/lib/infra/logger");
    try {
      return await lerCobrancasDoPlano(data.loja, context.userId, ambienteStripe());
    } catch (e) {
      const { code, type } = e as { code?: string; type?: string };
      logger.error("[billing] cobranças do plano não lidas", { code, type, loja: data.loja });
      throw new Error("COBRANCA_INDISPONIVEL", { cause: e });
    }
  });
