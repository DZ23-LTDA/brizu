import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/integrations/supabase/types-helpers";

/**
 * shops.timezone, ou erro. Quem não consegue ler o relógio da loja não adivinha o de Brasília: para,
 * e quem chamou decide se tenta de novo.
 */
export async function lerFusoDaLoja(
  cliente: SupabaseClient<Database>,
  shopId: string,
): Promise<string> {
  const { data, error } = await cliente
    .from("shops")
    .select("timezone")
    .eq("id", shopId)
    .maybeSingle();
  if (error || !data?.timezone) throw new Error("fuso_da_loja_nao_lido");
  return data.timezone;
}
