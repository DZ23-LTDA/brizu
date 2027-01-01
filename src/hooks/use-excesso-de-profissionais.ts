import { useQuery } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";

export const chaveDoExcesso = (shopId: string | null | undefined) => [
  "excesso-de-profissionais",
  shopId,
];

/** Quanto passou do limite do plano e até quando ajustar; null = dentro do limite, carregando ou com erro. */
export function useExcessoDeProfissionais(shopId: string) {
  const consulta = useQuery({
    queryKey: chaveDoExcesso(shopId),
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("brizu_aviso_de_excesso", { _shop_id: shopId });
      if (error) throw error;
      return data[0] ?? null;
    },
  });
  return consulta.isSuccess ? consulta.data : null;
}
