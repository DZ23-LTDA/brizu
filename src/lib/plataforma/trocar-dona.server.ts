import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

/**
 * Troca a dona da loja. É uma gravação só: na mesma transação, o gatilho da 20261124003158 tira da
 * equipe a dona anterior e põe a nova como owner (com a mesma dona, só a recoloca). Só volta sem erro com a troca confirmada.
 */
export async function trocarDonaDaLoja(
  admin: SupabaseClient<Database>,
  shopId: string,
  novaDonaId: string,
): Promise<{ anterior: string }> {
  const { data: antes, error: erroAntes } = await admin
    .from("shops")
    .select("owner_id")
    .eq("id", shopId)
    .maybeSingle();
  if (erroAntes) throw new Error(erroAntes.message);
  if (!antes) throw new Error("shop_not_found");

  const { data: trocada, error: erroTroca } = await admin
    .from("shops")
    .update({ owner_id: novaDonaId })
    .eq("id", shopId)
    // se outra troca passou na frente, esta não grava: a auditoria nunca registra a dona errada
    .eq("owner_id", antes.owner_id)
    .select("id")
    .maybeSingle();
  if (erroTroca) throw new Error(erroTroca.message);
  if (!trocada) throw new Error("shop_owner_changed");

  return { anterior: antes.owner_id };
}
