import { useQuery } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";

/**
 * Vencimento do plano da loja (shops.plan_expires_at), por UMA leitura pequena e compartilhada.
 *
 * Por que existe: a lista de colunas seguras do hook da loja (use-current-shop.ts) não traz essa coluna, e
 * quem lia `shop?.plan_expires_at` recebia sempre vazio ("Próxima cobrança: N/A" em Minha Assinatura, e o aviso
 * do Início sem o dia da carência). Aqui a leitura é própria, com a mesma chave em todas as telas (o cache
 * divide a resposta) e sem mudar o que o hook da loja entrega às outras telas.
 *
 * `habilitado` deixa o Início ler só na carência. Leitura que falha ou ainda não chegou: `lido` falso e
 * `vencimento` nulo (a tela mostra "sem data", nunca um dia inventado).
 */
export function useVencimentoDoPlano(
  shopId: string | null | undefined,
  habilitado = true,
): { vencimento: string | null; lido: boolean; carregando: boolean } {
  const consulta = useQuery({
    queryKey: ["shop-plan-expires-at", shopId],
    enabled: !!shopId && habilitado,
    staleTime: 60_000,
    // leitura que falha desiste cedo: a tela mostra "N/A" em vez de esperar as 3 tentativas padrão
    retry: 1,
    retryDelay: 400,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("shops")
        .select("plan_expires_at")
        .eq("id", shopId!)
        .maybeSingle();
      if (error) throw error;
      return (data as { plan_expires_at: string | null } | null)?.plan_expires_at ?? null;
    },
  });
  return {
    vencimento: consulta.isSuccess ? consulta.data : null,
    lido: consulta.isSuccess,
    carregando: !!shopId && habilitado && consulta.isPending,
  };
}
