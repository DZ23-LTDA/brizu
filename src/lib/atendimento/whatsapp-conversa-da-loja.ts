/**
 * Conferência de loja das server functions do WhatsApp: a conversa tem de ser
 * da loja que a tela está operando, e quem chama tem de ser da equipe dessa
 * loja. Antes, só o RLS protegia: quem é da equipe de DUAS lojas operava a
 * conversa de uma pela tela da outra (envio, mídia pelo Storage com a chave
 * de serviço, assumir/devolver, marcar lida, sugerir resposta).
 *
 * A equipe é conferida PRIMEIRO (não revela se a conversa existe a quem não é
 * da loja) e a conversa é buscada por id E loja: uma conversa de outra loja
 * não é encontrada. Falha ao conferir fecha a porta.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

export const RECUSA_SEM_EQUIPE = "Sem permissão para operar esta conversa";
export const RECUSA_OUTRA_LOJA = "Conversa não encontrada neste estabelecimento";
export const RECUSA_CONFERENCIA = "Não foi possível conferir a conversa. Tente de novo.";

/** quem chama é da equipe operacional da loja (is_shop_staff); senão, recusa */
export async function exigirEquipeDaLoja(
  supabase: SupabaseClient<Database>,
  userId: string,
  shopId: string,
): Promise<void> {
  const { data: equipe, error: erroEquipe } = await supabase.rpc("is_shop_staff", {
    _shop_id: shopId,
    _user_id: userId,
  });
  if (erroEquipe) throw new Error(RECUSA_CONFERENCIA);
  if (equipe !== true) throw new Error(RECUSA_SEM_EQUIPE);
}

export async function conversaDaLoja<T extends { id: string; shop_id: string }>(
  supabase: SupabaseClient<Database>,
  userId: string,
  conversationId: string,
  shopId: string,
  colunas: string,
): Promise<T> {
  await exigirEquipeDaLoja(supabase, userId, shopId);

  const { data: conversa, error } = await supabase
    .from("whatsapp_conversations")
    .select(colunas)
    .eq("id", conversationId)
    .eq("shop_id", shopId)
    .maybeSingle();
  if (error) throw new Error(RECUSA_CONFERENCIA);
  if (!conversa) throw new Error(RECUSA_OUTRA_LOJA);
  return conversa as unknown as T;
}
