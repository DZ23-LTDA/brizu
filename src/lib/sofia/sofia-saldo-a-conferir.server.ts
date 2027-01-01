import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  encaminharParaEquipe,
  MENSAGEM_TENTE_DE_NOVO,
} from "@/lib/atendimento/ficha-pelo-whatsapp.server";

export const MENSAGEM_CONFIRMAR_CADASTRO =
  "Para ver isso, preciso que a equipe confirme o seu cadastro. Já avisei por aqui.";
export const AVISO_CONFERIR_IDENTIDADE =
  "Conferir identidade: confirme o cadastro antes de contar pontos ou pacotes.";

/**
 * Pontos pedidos por um número que ficou parado (3279): a conversa vai para a equipe com o aviso. Sem a
 * marca no Atendimento, a resposta não promete que alguém foi avisado.
 */
export async function saldoSoDepoisDeConferir(shopId: string, conversaId: string) {
  if (!(await encaminharParaEquipe(shopId, conversaId, "conferir_identidade"))) {
    return { ok: false, error: "saldo_a_confirmar", message: MENSAGEM_TENTE_DE_NOVO };
  }
  // o aviso é um lembrete a mais: a conversa já está com a equipe se ele falhar
  await supabaseAdmin
    .from("whatsapp_conversations")
    .update({
      aviso_para_equipe: AVISO_CONFERIR_IDENTIDADE,
      aviso_para_equipe_em: new Date().toISOString(),
    })
    .eq("id", conversaId)
    .eq("shop_id", shopId);
  return { ok: false, error: "saldo_a_confirmar", message: MENSAGEM_CONFIRMAR_CADASTRO };
}
