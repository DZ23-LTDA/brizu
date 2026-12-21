import { createHash } from "node:crypto";
import { logger } from "@/lib/infra/logger";

/**
 * R50: a confirmação de uma ação na agenda feita por um item da fila da Sofia
 * fica registrada em whatsapp_messages com um id FIXO, derivado do item da
 * fila. A nova tentativa só considera a confirmação já enviada se encontrar
 * esse id com status "sent"; um texto igual de outra mensagem não conta (antes
 * a busca era pelo texto, e uma resposta igual marcava a confirmação como
 * aceita sem enviar).
 */
export function idDaConfirmacao(itemDaFilaId: string): string {
  const h = createHash("sha1").update(`brizu:sofia-confirmacao:${itemDaFilaId}`).digest();
  // formato de UUID versão 5 (nome + SHA-1), variante RFC 4122
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/** O evento que a página de saúde conta (brizu_saude_da_fila_da_sofia). */
export const EVENTO_ENVIADA_SEM_REGISTRO = "mensagem_enviada_sem_registro";

type SupabaseAdmin = typeof import("@/integrations/supabase/client.server").supabaseAdmin;

export type MensagemDaSofia = {
  id?: string;
  conversation_id: string;
  shop_id: string;
  body: string;
  status: "sent" | "failed";
  external_id: string | null;
  error?: string | null;
  media_type?: string | null;
};

async function idFixoJaGravado(admin: SupabaseAdmin, mensagem: MensagemDaSofia): Promise<boolean> {
  try {
    const { data, error } = await admin
      .from("whatsapp_messages")
      .select("id")
      .eq("id", mensagem.id!)
      .eq("conversation_id", mensagem.conversation_id)
      .eq("shop_id", mensagem.shop_id)
      .eq("status", "sent")
      .maybeSingle();
    return !error && Boolean(data);
  } catch {
    return false;
  }
}

/**
 * Grava a mensagem de saída da Sofia (sent_by nulo). Se o banco recusar uma
 * mensagem que já SAIU ao cliente, não finge sucesso nem reenvia: fica no log
 * e em integration_logs (a saúde da Sofia conta as das últimas 24 h).
 * Devolve true quando gravou, ou quando o id fixo já estava gravado nesta
 * conversa e loja, como enviada (outra tentativa registrou a mesma confirmação).
 */
export async function registrarMensagemDaSofia(
  admin: SupabaseAdmin,
  mensagem: MensagemDaSofia,
): Promise<boolean> {
  let erro: { code?: string; message: string } | null = null;
  try {
    const { error } = await admin.from("whatsapp_messages").insert({
      ...(mensagem.id ? { id: mensagem.id } : {}),
      conversation_id: mensagem.conversation_id,
      shop_id: mensagem.shop_id,
      direction: "outbound",
      body: mensagem.body,
      status: mensagem.status,
      external_id: mensagem.external_id,
      error: mensagem.error ?? null,
      media_type: mensagem.media_type ?? null,
      sent_by: null,
    });
    erro = error;
  } catch (e) {
    erro = { message: e instanceof Error ? e.message : "desconhecido" };
  }
  if (!erro) return true;
  // conflito de chave única: só conta como já registrado se a linha do id fixo
  // existe nesta conversa e loja e saiu (outra chave única, como o external_id
  // repetido, é falha de registro como qualquer outra)
  if (mensagem.id && erro.code === "23505" && (await idFixoJaGravado(admin, mensagem))) {
    return true;
  }

  const contexto = {
    conversation_id: mensagem.conversation_id,
    codigo: erro.code ?? null,
    status: mensagem.status,
    confirmacao: Boolean(mensagem.id),
  };
  if (mensagem.status !== "sent") {
    logger.warn("[sofia] envio que falhou não ficou registrado", contexto);
    return false;
  }
  logger.error("[sofia] mensagem enviada ao cliente sem registro no Atendimento", {
    ...contexto,
    motivo: erro.message,
  });
  try {
    const { error } = await admin.from("integration_logs").insert({
      shop_id: mensagem.shop_id,
      provider: "sofia",
      event: EVENTO_ENVIADA_SEM_REGISTRO,
      status: "error",
      error: erro.code ?? "erro_no_registro",
      payload: contexto,
    });
    if (error) {
      logger.error("[sofia] nem o registro da falha foi gravado", { codigo: error.code ?? null });
    }
  } catch (e) {
    logger.error("[sofia] nem o registro da falha foi gravado", {
      motivo: e instanceof Error ? e.message : "desconhecido",
    });
  }
  return false;
}
