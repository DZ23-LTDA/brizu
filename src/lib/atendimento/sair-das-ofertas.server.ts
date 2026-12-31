// SERVER-ONLY. O pedido de saída recebido por qualquer um dos webhooks do
// WhatsApp (F27-9): registra a recusa, responde e deixa rastro para a equipe.
import { RESPOSTA } from "@/lib/atendimento/finalidade-do-envio";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { textoDaSaida } from "@/lib/atendimento/pedido-de-sair";
import { sendText } from "@/lib/atendimento/whatsapp-hub.server";
import { comTentativas } from "@/lib/infra/com-tentativas";
import { logger } from "@/lib/infra/logger";

export type Saida = { resultado: "registrado" | "ja_fora" | "sem_ficha"; loja: string };

/**
 * Grava a recusa no banco, insistindo numa falha passageira (repetir não grava
 * em dobro). Lança quando não gravou: quem chama decide se pede a reentrega ou se
 * deixa a mensagem seguir para a equipe, sem dizer que saiu.
 */
export async function registrarSaida(shopId: string, phone: string): Promise<Saida> {
  const { data, error } = await comTentativas(() =>
    supabaseAdmin.rpc("brizu_sair_das_ofertas", { _shop_id: shopId, _telefone: phone }),
  );
  if (error) throw new Error(`sair_nao_registrado: ${error.message}`);
  return data as unknown as Saida;
}

/**
 * Responde ao cliente e anota na conversa. A chave do envio é a mensagem que
 * chegou: reentrega não responde duas vezes. Falha no envio não desfaz a recusa
 * e não é tentada de novo sozinha: fica anotada como "failed" para a equipe.
 */
export async function responderSaida(entrada: {
  shopId: string;
  phone: string;
  conversationId: string;
  mensagemId: string;
  saida: Saida;
}): Promise<void> {
  const { shopId, phone, conversationId, saida } = entrada;
  const body = textoDaSaida(saida.loja);
  let status: "sent" | "failed" = "failed";
  let externalId: string | null = null;
  try {
    const enviado = await sendText({
      shopId,
      to: phone,
      text: body,
      externalId: `sair:${entrada.mensagemId}`,
      finalidade: RESPOSTA,
    });
    status = enviado.status === "sent" ? "sent" : "failed";
    externalId = enviado.id ?? null;
  } catch (e) {
    logger.warn("[sair] a confirmação não saiu", { shopId, erro: (e as Error).message });
  }
  const { error: semRegistro } = await comTentativas(() =>
    supabaseAdmin.from("whatsapp_messages").upsert(
      {
        conversation_id: conversationId,
        shop_id: shopId,
        direction: "outbound",
        body,
        status,
        external_id: externalId ?? `sair:${entrada.mensagemId}`,
      },
      { onConflict: "shop_id, external_id" },
    ),
  );
  const { error: semRastro } = await comTentativas(() =>
    supabaseAdmin.from("whatsapp_message_logs").insert({
      shop_id: shopId,
      conversation_id: conversationId,
      kind: "marketing:opt_out",
      level: "info",
      source: "webhook",
      payload: { resultado: saida.resultado, confirmacao: status },
    }),
  );
  if (semRegistro || semRastro) {
    logger.warn("[sair] resposta ou registro não anotados", {
      shopId,
      erro: semRegistro?.message ?? semRastro?.message,
    });
  }
}
