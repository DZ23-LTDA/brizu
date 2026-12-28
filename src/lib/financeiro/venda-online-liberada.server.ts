import { supabaseAdmin } from "@/integrations/supabase/client.server";

/**
 * O estabelecimento pode ABRIR cobrança online nova (20261124003533)? Trinta dias sem o aceite da dona numa versão dos termos com a
 * cláusula da contestação param só isto. Estorno, contestação, cobrança de falta e cobrança já aberta não perguntam aqui.
 * Falha de leitura é erro: sem saber, não se vende nem se manda o cliente pagar no local.
 */
export async function vendaOnlineLiberada(lojaId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("brizu_venda_online_liberada", {
    _shop_id: lojaId,
  });
  if (error) throw new Error("VENDA_ONLINE_LEITURA_FALHOU");
  return data === true;
}
