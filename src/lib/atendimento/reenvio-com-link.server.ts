import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { RECUSA_CONFERENCIA } from "@/lib/atendimento/whatsapp-conversa-da-loja";
import type { HorarioDoLink } from "@/lib/link-do-horario";
import { hashDoToken } from "@/lib/link-do-horario.server";

/**
 * O texto inteiro de uma resposta que levava o link do horário, para reenviar. A mensagem guarda o
 * código escondido (brizu_esconder_codigo_do_link); o inteiro só existe no evento da fila. Null
 * quando não há o que reenviar: evento ausente, com o texto já apagado ou de outra conversa, link que não abre mais
 * (cancelado, encerrado, ficha a conferir) ou horário que já começou.
 *
 * Quem chama confere antes que a conversa é da loja e que a pessoa é da equipe.
 */
export async function textoComLinkQueAbre(alvo: {
  mensagemId: string;
  conversaId: string;
  shopId: string;
}): Promise<string | null> {
  const { data: evento, error } = await supabaseAdmin
    .from("domain_events")
    .select("payload")
    .eq("aggregate_id", alvo.mensagemId)
    .eq("tenant_id", alvo.shopId)
    .eq("event_type", "WHATSAPP_REPLY_REQUESTED")
    .maybeSingle();
  if (error) throw new Error(RECUSA_CONFERENCIA);

  const { conversation_id: conversa, text: texto } = (evento?.payload ?? {}) as {
    conversation_id?: unknown;
    text?: unknown;
  };
  if (conversa !== alvo.conversaId || typeof texto !== "string") return null;

  const codigos = [...texto.matchAll(/\/horario#t=([A-Za-z0-9_-]+)/g)].map((m) => m[1]!);
  if (codigos.length === 0) return null;
  for (const codigo of codigos) {
    const { data, error: erroDoLink } = await supabaseAdmin.rpc("brizu_horario_pelo_link", {
      _hash: hashDoToken(codigo),
    });
    if (erroDoLink) throw new Error(RECUSA_CONFERENCIA);
    const horario = data as HorarioDoLink | null;
    if (!horario || !(new Date(horario.inicio).getTime() > Date.now())) return null;
  }
  return texto;
}
