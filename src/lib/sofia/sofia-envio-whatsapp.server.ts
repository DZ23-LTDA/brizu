/**
 * Envio de WhatsApp pela Sofia com confirmação por BOTÃO (migração
 * 20261124001930).
 *
 * O modelo nunca envia. A ferramenta `send_whatsapp_message` só gera a prévia:
 * `emitirConfirmacaoEnvio` grava (loja, usuário, conversa, destino, texto, hash
 * do conteúdo) e devolve um nonce aleatório que vence em 10 minutos. A tela
 * mostra a prévia com os botões "Confirmar envio" e "Cancelar", que mandam só o
 * nonce (e a loja e a conversa abertas) às funções de servidor
 * (`sofia-envio-whatsapp.functions.ts`). `confirmarEnvioSofia` consome o nonce
 * no banco (compara-e-troca, uso único; confere loja, usuário, conversa, prazo,
 * papel e o hash do conteúdo gravado) e só então envia o texto GRAVADO pelo hub,
 * com a chave `sofia-confirmacao:<nonce>` (a trava durável do hub impede um
 * segundo POST da mesma confirmação). Nonce reusado, vencido, de outra pessoa
 * ou conversa, ou com conteúdo trocado: nada sai. Um "sim" no histórico não
 * envia nada. Um nonce consumido nunca volta a valer: se o hub recusa antes do
 * POST (nada saiu), o servidor emite uma prévia nova do mesmo conteúdo (a
 * emissão recusa enquanto um envio equivalente pode estar em voo ou ter saído)
 * e a tela troca o nonce do cartão.
 */
import { OPERACIONAL } from "@/lib/atendimento/finalidade-do-envio";
import { createHash } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";

type RpcSolto = (
  fn: string,
  args: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
const rpc = (fn: string, args: Record<string, unknown>) =>
  (supabaseAdmin.rpc as unknown as RpcSolto).call(supabaseAdmin, fn, args);

const primeira = <T>(data: unknown): T | null =>
  ((Array.isArray(data) ? data[0] : data) as T | null | undefined) ?? null;

export type ContextoEnvio = { shopId: string; userId: string; threadId: string };

/** sha256 de "<destino só dígitos>\n<texto>" em hex (o mesmo do banco). */
export function hashConteudoEnvio(to: string, text: string): string {
  return createHash("sha256")
    .update(`${to.replace(/\D/g, "")}\n${text}`, "utf8")
    .digest("hex");
}

export type Previa = { nonce: string; venceEm: string; destino: string };

/** Grava a prévia e devolve o nonce para o botão "Confirmar envio". */
export async function emitirConfirmacaoEnvio(
  ctx: ContextoEnvio,
  conteudo: { to: string; text: string },
  /** só no retry do servidor: o nonce cujo envio acabou de falhar (já terminou) */
  substituiNonce?: string,
): Promise<Previa> {
  const { data, error } = await rpc("brizu_sofia_emitir_confirmacao_envio", {
    _shop_id: ctx.shopId,
    _user_id: ctx.userId,
    _thread_id: ctx.threadId,
    _destino: conteudo.to,
    _texto: conteudo.text,
    ...(substituiNonce ? { _substitui_nonce: substituiNonce } : {}),
  });
  if (error) {
    // um envio equivalente pode estar em voo ou ter saído: o banco não emite outro
    for (const motivo of [
      "sofia_confirmacao_envio_em_andamento",
      "sofia_confirmacao_sem_permissao",
      "sofia_confirmacao_conteudo_invalido",
      "sofia_confirmacao_contexto_invalido",
    ]) {
      if (error.message.includes(motivo)) throw new Error(motivo);
    }
    throw new Error("sofia_confirmacao_nao_emitida");
  }
  const r = primeira<{
    nonce?: string;
    vence_em?: string;
    destino?: string;
    conteudo_hash?: string;
  }>(data);
  if (!r?.nonce || !r.vence_em || !r.destino) throw new Error("sofia_confirmacao_nao_emitida");
  if (r.conteudo_hash !== hashConteudoEnvio(conteudo.to, conteudo.text)) {
    throw new Error("sofia_confirmacao_hash_divergente");
  }
  return { nonce: r.nonce, venceEm: r.vence_em, destino: r.destino };
}

export type ResultadoConfirmacao =
  | { status: "sent"; id?: string }
  | { status: "not_sent"; motivo: string }
  | { status: "retry"; motivo: string; nonce: string; venceEm: string }
  | { status: "error"; motivo: string };

/** Botão "Confirmar envio": consome o nonce (uso único) e envia o conteúdo gravado. */
export async function confirmarEnvioSofia(
  ctx: ContextoEnvio,
  nonceRecebido: string,
): Promise<ResultadoConfirmacao> {
  // forma canônica (o banco normaliza o uuid; a chave do hub tem de bater com
  // 'sofia-confirmacao:' || nonce::text, que é minúsculo)
  const nonce = nonceRecebido.toLowerCase();
  const { data, error } = await rpc("brizu_sofia_consumir_confirmacao_envio", {
    _nonce: nonce,
    _shop_id: ctx.shopId,
    _user_id: ctx.userId,
    _thread_id: ctx.threadId,
  });
  // sem a confirmação consumida, nada sai (falha fechada)
  if (error) return { status: "error", motivo: "confirmacao_indisponivel" };
  const r = primeira<{
    ok?: boolean;
    motivo?: string | null;
    destino?: string | null;
    texto?: string | null;
    conteudo_hash?: string | null;
    substituto?: string | null;
    substituto_vence_em?: string | null;
  }>(data);
  // já usada, mas há uma prévia nova equivalente valendo (o "nada saiu" antes
  // de recarregar a tela): devolve-a para o cartão trocar o nonce; nada sai
  if (r?.ok === false && r.motivo === "ja_usada" && r.substituto && r.substituto_vence_em) {
    return {
      status: "retry",
      motivo: "substituida",
      nonce: r.substituto,
      venceEm: r.substituto_vence_em,
    };
  }
  if (!r || r.ok !== true) return { status: "not_sent", motivo: r?.motivo ?? "nao_encontrada" };
  if (!r.destino || !r.texto || r.conteudo_hash !== hashConteudoEnvio(r.destino, r.texto)) {
    return { status: "not_sent", motivo: "conteudo_alterado" };
  }
  try {
    const { sendText } = await import("@/lib/atendimento/whatsapp-hub.server");
    const enviado = await sendText({
      to: r.destino,
      text: r.texto,
      shopId: ctx.shopId,
      externalId: `sofia-confirmacao:${nonce}`,
      finalidade: OPERACIONAL,
      // desfecho incerto (ex.: Meta sem recibo) vira erro explícito, nunca
      // um falso "enviado"
      deliveryRetries: 0,
    });
    return { status: "sent", id: enviado.id };
  } catch (e) {
    // pode ter saído: a trava do hub fica incerta e nada é reenviado sozinho
    if (e instanceof OutboxDeliveryUncertainError) {
      return { status: "error", motivo: "envio_incerto" };
    }
    const motivo = e instanceof Error ? e.message : "envio_falhou";
    // Este nonce nunca volta a valer. Se nada saiu (trava do hub 'falhou'), o
    // banco aceita uma prévia NOVA do mesmo conteúdo pelo caminho da emissão
    // (mesma trava; recusa se o envio pode estar em voo ou ter saído) e a tela
    // troca o nonce do cartão para tentar de novo.
    try {
      // o envio deste nonce já terminou (sendText voltou): sem trava dele, nada
      // foi postado; o banco ainda recusa se a trava diz que pode ter saído
      const nova = await emitirConfirmacaoEnvio(ctx, { to: r.destino, text: r.texto }, nonce);
      return { status: "retry", motivo, nonce: nova.nonce, venceEm: nova.venceEm };
    } catch {
      return { status: "error", motivo };
    }
  }
}

/** Botão "Cancelar": queima o nonce sem enviar. */
export async function cancelarEnvioSofia(ctx: ContextoEnvio, nonce: string): Promise<boolean> {
  const { data, error } = await rpc("brizu_sofia_cancelar_confirmacao_envio", {
    _nonce: nonce,
    _shop_id: ctx.shopId,
    _user_id: ctx.userId,
    _thread_id: ctx.threadId,
  });
  if (error) throw new Error("sofia_cancelamento_indisponivel");
  return data === true;
}
