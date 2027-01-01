import { supabase } from "@/integrations/supabase/client";

/**
 * Lojas que o usuário logado JÁ avaliou (uma avaliação por usuário e loja:
 * shop_reviews, onConflict shop_id,user_id). O histórico só oferece "Avaliar"
 * onde ainda não há avaliação.
 *
 * `falhou` = a leitura deu erro (ou rejeitou): sem saber se já avaliou, a tela
 * NÃO oferece "Avaliar" (nunca convida a avaliar de novo quem já avaliou).
 */
export async function lojasJaAvaliadas(
  userId: string,
  ids: readonly string[],
): Promise<{ avaliadas: Set<string>; falhou: boolean }> {
  const unicos = [...new Set(ids)];
  const avaliadas = new Set<string>();
  if (unicos.length === 0) return { avaliadas, falhou: false };
  try {
    const { data, error } = await supabase
      .from("shop_reviews")
      .select("shop_id")
      .eq("user_id", userId)
      .in("shop_id", unicos);
    for (const l of (data ?? []) as Array<{ shop_id: string }>) avaliadas.add(l.shop_id);
    return { avaliadas, falhou: !!error };
  } catch {
    return { avaliadas, falhou: true };
  }
}
