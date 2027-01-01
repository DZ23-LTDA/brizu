/** O que este aparelho sabe da conta só de WhatsApp (20261124003497). */
import { supabase } from "@/integrations/supabase/client";

export type MeuAparelho = {
  a_confirmar: boolean;
  novos: { id: string; desde: string }[];
  fichas_passadas: { loja: string; em: string }[];
};

export async function lerMeuAparelho(): Promise<MeuAparelho | null> {
  const { data, error } = await supabase.rpc("brizu_meu_aparelho");
  if (error) throw error;
  return data as unknown as MeuAparelho | null;
}
