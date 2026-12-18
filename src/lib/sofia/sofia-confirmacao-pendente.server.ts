import { OPERACIONAL } from "@/lib/atendimento/finalidade-do-envio";
import type { ConferirPrazo } from "@/lib/sofia/sofia-prazo";

/**
 * R50: a confirmação de uma ação na agenda já feita no prazo (reservar,
 * remarcar, cancelar) cujo envio falhou. A nova tentativa não roda o modelo nem
 * age de novo: reenvia o texto que a tentativa anterior guardou na linha
 * (payload.confirmacao_pendente, por brizu_sofia_registrar_acao) e confere só a
 * vez (modo "confirmar": a idade não barra, o teto de tentativas é próprio).
 * Sem texto guardado (o worker caiu entre a ação e o envio), não há o que
 * reenviar: a conversa vai para a fila da equipe com o aviso "confirmação não
 * enviada" (brizu_sofia_confirmacao_para_equipe).
 */
export type ResultadoDoReenvio =
  | { mode: "accepted"; statusCode: number }
  | { mode: "failed"; code: string }
  // a linha não é mais desta tentativa (outro worker) ou já foi para a equipe
  | { mode: "expired" };

type ItemDaFila = { shop_id: string; conversation_id: string; acao_feita_em: string | null };

/** O mesmo texto que o gatilho do banco grava (trg_sofia_confirmacao_nao_enviada). */
export const AVISO_CONFIRMACAO_NAO_ENVIADA =
  "Confirmação não enviada: a Sofia fez a ação na agenda, mas a confirmação não chegou ao cliente. Avise o cliente.";

/**
 * A ação foi feita, mas o registro dela na fila falhou (erro no banco) e a
 * confirmação também não saiu: sem a marca, a linha morreria por idade sem
 * chamar a equipe. Aqui a conversa vai para a fila da equipe direto, pela
 * tabela (human_requested passa pela regra única do pedido de atendente).
 * false = não conseguiu marcar (a fila tenta de novo).
 */
export async function avisarEquipeSemRegistro(item: ItemDaFila): Promise<boolean> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin
    .from("whatsapp_conversations")
    .update({
      human_requested: true,
      aviso_para_equipe: AVISO_CONFIRMACAO_NAO_ENVIADA,
      aviso_para_equipe_em: new Date().toISOString(),
    })
    .eq("id", item.conversation_id)
    .eq("shop_id", item.shop_id)
    .select("id")
    .maybeSingle();
  if (error || !data) return false;
  // prioridade alta como no gatilho do banco, sem rebaixar uma conversa crítica
  await supabaseAdmin
    .from("whatsapp_conversations")
    .update({ priority: "alto" })
    .eq("id", item.conversation_id)
    .eq("shop_id", item.shop_id)
    .not("priority", "in", "(critico,alto)");
  return true;
}

export async function reenviarConfirmacaoPendente(
  payload: Record<string, unknown>,
  item: ItemDaFila,
  noPrazo: ConferirPrazo,
  paraEquipe: () => Promise<boolean>,
): Promise<ResultadoDoReenvio> {
  const guardado = payload.confirmacao_pendente;
  const texto = typeof guardado === "string" ? guardado.trim() : "";
  if (!texto) {
    await paraEquipe();
    return { mode: "expired" };
  }
  if (!(await noPrazo("confirmar"))) return { mode: "expired" };

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: conversa, error } = await supabaseAdmin
    .from("whatsapp_conversations")
    .select("phone")
    .eq("id", item.conversation_id)
    .eq("shop_id", item.shop_id)
    .maybeSingle();
  const telefone = (conversa as { phone?: string | null } | null)?.phone;
  if (error || !telefone) return { mode: "failed", code: "SOFIA_CONFIRMACAO_SEM_CONVERSA" };

  // (só mensagem da Sofia, sent_by nulo: a da equipe não conta como esta confirmação)
  // já saiu numa tentativa anterior (o envio foi aceito e registrado, mas a
  // linha não foi completada: o worker caiu ou perdeu a vez): não manda de novo
  if (item.acao_feita_em) {
    const { data: jaSaiu, error: erroDaBusca } = await supabaseAdmin
      .from("whatsapp_messages")
      .select("id")
      .eq("conversation_id", item.conversation_id)
      .eq("shop_id", item.shop_id)
      .eq("direction", "outbound")
      .eq("status", "sent")
      .is("sent_by", null)
      .eq("body", texto)
      .gte("created_at", item.acao_feita_em)
      .limit(1)
      .maybeSingle();
    if (erroDaBusca) return { mode: "failed", code: "SOFIA_CONFIRMACAO_SEM_HISTORICO" };
    if (jaSaiu) return { mode: "accepted", statusCode: 208 };
  }

  const { sendTextForShop } = await import("@/lib/atendimento/evolution.server");
  // a confirmação de uma ação na agenda é operacional (portão do envio, F27-10)
  const envio = await sendTextForShop(item.shop_id, telefone, texto, { finalidade: OPERACIONAL });
  // o envio que falhou não vira mensagem no Atendimento a cada tentativa: a
  // falha vai para a fila (nova tentativa) e, no teto, para a equipe
  if (!envio.sent) {
    return {
      mode: "failed",
      code: `SOFIA_CONFIRMACAO_REENVIO_FALHOU${envio.skipped ? `:${envio.skipped}` : ""}`,
    };
  }
  await supabaseAdmin.from("whatsapp_messages").insert({
    conversation_id: item.conversation_id,
    shop_id: item.shop_id,
    direction: "outbound",
    body: texto,
    status: "sent",
    external_id: envio.externalId ?? null,
    sent_by: null,
  });
  await supabaseAdmin
    .from("whatsapp_conversations")
    .update({
      last_message_preview: texto.slice(0, 120),
      last_message_at: new Date().toISOString(),
    })
    .eq("id", item.conversation_id)
    .eq("shop_id", item.shop_id);
  return { mode: "accepted", statusCode: 200 };
}
