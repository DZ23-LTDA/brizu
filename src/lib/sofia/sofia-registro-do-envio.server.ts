import { createHash } from "node:crypto";
import { avisoParaEquipe } from "@/lib/atendimento/aviso-para-equipe";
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

/**
 * O aviso à equipe quando a resposta SAIU ao cliente mas não ficou registrada
 * no Atendimento (R50, lote 3): a equipe confere com o cliente; nada é
 * reenviado e nada automático vai ao cliente.
 */
export const AVISO_RESPOSTA_SEM_REGISTRO =
  "Resposta sem registro: a Sofia respondeu ao cliente, mas a mensagem não ficou no Atendimento. Confira com o cliente o que ele recebeu.";

/**
 * Leva a conversa para a fila da equipe com um aviso, pela tabela
 * (human_requested passa pela regra única do pedido de atendente, que não
 * manda nada ao cliente), com prioridade alta sem rebaixar uma crítica. A
 * central de atendimento agrupa os avisos de uma rajada. Um aviso ainda vigente
 * (o do pedido de atendente aberto, como a confirmação não enviada) não é
 * apagado: o novo é somado a ele. A gravação só vale se o aviso ainda for o
 * que foi lido (outra falha ou o gatilho do banco pode ter gravado no meio);
 * se mudou, lê de novo e soma outra vez, até TENTATIVAS_DO_AVISO vezes.
 * false = não conseguiu marcar (erro no banco).
 */
const TENTATIVAS_DO_AVISO = 3;

export async function levarConversaAEquipe(
  admin: SupabaseAdmin,
  conversa: { conversation_id: string; shop_id: string },
  aviso: string,
): Promise<boolean> {
  try {
    let gravou = false;
    for (let tentativa = 0; tentativa < TENTATIVAS_DO_AVISO && !gravou; tentativa++) {
      const { data: atual, error: erroDaLeitura } = await admin
        .from("whatsapp_conversations")
        .select("human_requested, human_requested_at, aviso_para_equipe, aviso_para_equipe_em")
        .eq("id", conversa.conversation_id)
        .eq("shop_id", conversa.shop_id)
        .maybeSingle();
      if (erroDaLeitura || !atual) return false;
      const vigente = avisoParaEquipe(atual);
      const texto = !vigente ? aviso : vigente.includes(aviso) ? vigente : `${vigente} ${aviso}`;
      const gravacao = admin
        .from("whatsapp_conversations")
        .update({
          human_requested: true,
          aviso_para_equipe: texto,
          aviso_para_equipe_em: new Date().toISOString(),
        })
        .eq("id", conversa.conversation_id)
        .eq("shop_id", conversa.shop_id);
      // só grava se o aviso ainda é o que foi lido; senão, nenhuma linha muda
      const { data, error } = await (
        atual.aviso_para_equipe === null
          ? gravacao.is("aviso_para_equipe", null)
          : gravacao.eq("aviso_para_equipe", atual.aviso_para_equipe)
      )
        .select("id")
        .maybeSingle();
      if (error) return false;
      gravou = Boolean(data);
    }
    if (!gravou) return false;
    // prioridade alta como no gatilho do banco, sem rebaixar uma conversa crítica
    await admin
      .from("whatsapp_conversations")
      .update({ priority: "alto" })
      .eq("id", conversa.conversation_id)
      .eq("shop_id", conversa.shop_id)
      .not("priority", "in", "(critico,alto)");
    return true;
  } catch (e) {
    logger.warn("[sofia] não levou a conversa à equipe", {
      conversation_id: conversa.conversation_id,
      motivo: e instanceof Error ? e.message : "desconhecido",
    });
    return false;
  }
}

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
  // o cliente recebeu uma resposta que a equipe não vê: a conversa vai para a
  // equipe conferir (sem reenvio: o item da fila completa como antes)
  if (!(await levarConversaAEquipe(admin, mensagem, AVISO_RESPOSTA_SEM_REGISTRO))) {
    logger.error("[sofia] resposta sem registro e a equipe não foi avisada", {
      conversation_id: mensagem.conversation_id,
    });
  }
  return false;
}
