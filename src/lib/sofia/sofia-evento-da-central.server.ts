import { numeroBloqueado } from "@/lib/atendimento/numero-bloqueado.server";

/**
 * A fila da Sofia guarda só identificadores (R64-C). A central externa (desligada por padrão) espera o evento da Evolution:
 * ele é remontado do banco na hora do envio, só com o texto, o telefone e o nome. Mídia não vai (áudio vai como a transcrição
 * gravada). Só mensagem RECEBIDA e daquela conversa: o webhook só enfileira recebidas.
 */
export async function eventoDaCentral(
  item: { shop_id: string; conversation_id: string; message_id: string },
  payload: Record<string, unknown>,
): Promise<Record<string, unknown> | "numero_bloqueado" | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const [mensagem, conversa] = await Promise.all([
    supabaseAdmin
      .from("whatsapp_messages")
      .select("body, external_id")
      .eq("shop_id", item.shop_id)
      .eq("conversation_id", item.conversation_id)
      .eq("direction", "inbound")
      .eq("id", item.message_id)
      .maybeSingle(),
    supabaseAdmin
      .from("whatsapp_conversations")
      .select("phone, contact_name")
      .eq("shop_id", item.shop_id)
      .eq("id", item.conversation_id)
      .maybeSingle(),
  ]);
  if (mensagem.error || conversa.error || !mensagem.data || !conversa.data) return null;
  // sem o id do provedor ou o telefone o evento sairia inválido, depois de gastar a reserva
  if (!mensagem.data.external_id || !conversa.data.phone) return null;
  // número bloqueado (3436) também não gasta a IA da central; sem resposta do banco, a fila tenta de novo
  const bloqueado = await numeroBloqueado(supabaseAdmin, item.shop_id, conversa.data.phone);
  if (bloqueado !== false) return bloqueado ? "numero_bloqueado" : null;
  return {
    event: "messages.upsert",
    instance: payload.instance,
    data: {
      key: {
        id: mensagem.data.external_id,
        remoteJid: `${conversa.data.phone}@s.whatsapp.net`,
        fromMe: false,
      },
      pushName: conversa.data.contact_name,
      message: { conversation: mensagem.data.body ?? "" },
    },
  };
}
