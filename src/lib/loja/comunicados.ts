/** Comunicados da plataforma no painel (3469): o banco decide quem vê o quê, e em que ordem. */
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { formaDoComunicado, type Comunicado } from "@/lib/comum/comunicado";

export async function lerComunicadosDoPainel(shopId: string): Promise<Comunicado[]> {
  const { data, error } = await supabase.rpc("brizu_comunicados_do_painel", { _shop_id: shopId });
  if (error) throw error;
  return z.array(formaDoComunicado).parse(data);
}

export async function marcarComunicadoComoLido(shopId: string, id: string): Promise<void> {
  const { error } = await supabase.rpc("brizu_comunicado_li", { _shop_id: shopId, _id: id });
  if (error) throw error;
}
