import { useQuery } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";
import type { EstadoDoPlano } from "@/lib/financeiro/billing/rotulo-do-plano";

/**
 * Estado do plano da loja como o BANCO o resolve (dz23_plan_state, a mesma regra
 * da RLS): tier efetivo e acesso FULL / TRIAL / GRACE / RESTRICTED. Usado pelo
 * selo do cabeçalho do painel (PLANO-BRIZU 2.3f). Sem loja, carregando ou com
 * erro, devolve null: o selo some em vez de adivinhar.
 */
export function useEstadoDoPlano(shopId: string | null | undefined): EstadoDoPlano | null {
  const consulta = useQuery({
    queryKey: ["dz23-plan-state", shopId],
    enabled: !!shopId,
    staleTime: 60_000,
    queryFn: async (): Promise<EstadoDoPlano | null> => {
      const { data, error } = await supabase.rpc("dz23_plan_state", { _shop_id: shopId! });
      if (error) throw error;
      const linha = (Array.isArray(data) ? data[0] : data) as
        | { tier: string | null; access: string }
        | undefined;
      return linha ? { tier: linha.tier, access: linha.access } : null;
    },
  });
  return consulta.isSuccess ? consulta.data : null;
}
