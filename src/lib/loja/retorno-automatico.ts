/** Convite de retorno em Automações (3484): quem vê, quem liga e quantas pessoas recebem é decidido no banco. */
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";

const formaDoConvite = z.object({
  ligado_em: z.string().nullable(),
  pode_mudar: z.boolean(),
  servicos_com_prazo: z.number(),
  pagina_no_ar: z.boolean(),
  pela_meta: z.boolean(),
  recebem: z.number(),
  de_fora: z.record(z.string(), z.number()),
  enviados_em_30_dias: z.number(),
});
export type ConviteDeRetorno = z.infer<typeof formaDoConvite>;

export async function lerConviteDeRetorno(shopId: string): Promise<ConviteDeRetorno> {
  const { data, error } = await supabase.rpc("brizu_retorno_automatico", { _shop_id: shopId });
  if (error) throw error;
  return formaDoConvite.parse(data);
}

export async function ligarConviteDeRetorno(
  shopId: string,
  ligar: boolean,
): Promise<ConviteDeRetorno> {
  const { data, error } = await supabase.rpc("brizu_ligar_retorno_automatico", {
    _shop_id: shopId,
    _ligar: ligar,
  });
  if (error) throw error;
  return formaDoConvite.parse(data);
}

/** Por que alguém com data de retorno não recebe, na ordem em que a tela mostra. `aceite` tem texto próprio. */
export const MOTIVOS_DE_FORA: Record<string, string> = {
  marcou: "já têm horário marcado",
  voltou: "já voltaram",
  telefone: "estão sem telefone válido",
  bloqueado: "estão com o número bloqueado",
  servico: "fizeram um serviço que saiu do agendamento",
  desfeito: "tiveram o atendimento desfeito",
  ficha: "tiveram a ficha apagada",
};
