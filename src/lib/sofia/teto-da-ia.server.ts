import { createHash } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit } from "@/lib/infra/rate-limit.server";
import { AVISO_TETO_DO_MES, mesDoTeto, TETOS_DA_IA, type UsoDaIa } from "@/lib/sofia/teto-da-ia";

const UMA_HORA_S = 3600;
/** O mês está na chave; a janela só precisa durar mais que ele para não zerar no meio. */
const JANELA_DO_MES_S = 32 * 24 * UMA_HORA_S;

/** "indisponivel" = o contador não respondeu: sem saber o gasto, a IA não é chamada. */
type Teto = "liberado" | "conversa" | "estabelecimento" | "indisponivel";

/**
 * Conta um uso da IA e diz se ele cabe nos tetos. Chamar logo antes do gasto. A
 * conversa vem primeiro: um número barrado não consome o mês do estabelecimento.
 */
export async function contarUsoDaIa(
  uso: UsoDaIa,
  shopId: string,
  conversaId: string,
  agora: Date = new Date(),
): Promise<Teto> {
  const teto = TETOS_DA_IA[uso];
  const daConversa = await checkRateLimit(
    `sofia-wa:${uso}:conversa:${conversaId}`,
    teto.porConversaNaHora,
    UMA_HORA_S,
  );
  // contagem zero é a marca de erro do checkRateLimit
  if (!daConversa.allowed) return daConversa.count === 0 ? "indisponivel" : "conversa";
  const doMes = await checkRateLimit(
    `sofia-wa:${uso}:mes:${shopId}:${mesDoTeto(agora)}`,
    teto.porEstabelecimentoNoMes,
    JANELA_DO_MES_S,
  );
  if (doMes.allowed) return "liberado";
  if (doMes.count === 0) return "indisponivel";
  await avisarTetoDoMes(shopId, agora);
  return "estabelecimento";
}

/** Id fixo do aviso do mês: conversas que passam do teto juntas gravam um aviso só. */
function idDoAviso(shopId: string, agora: Date): string {
  const h = createHash("sha256").update(`${AVISO_TETO_DO_MES}:${shopId}:${mesDoTeto(agora)}`);
  return h.digest("hex").replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-4$3-8$4-$5");
}

/** Um aviso por mês, no sino do painel. Falha aqui não muda o atendimento. */
async function avisarTetoDoMes(shopId: string, agora: Date): Promise<void> {
  try {
    const { error } = await supabaseAdmin.from("platform_notifications").upsert(
      {
        id: idDoAviso(shopId, agora),
        kind: AVISO_TETO_DO_MES,
        severity: "warning",
        title: "A Sofia atingiu o limite do mês",
        message: "Até o fim do mês, as conversas do WhatsApp vão direto para a equipe.",
        source_shop_id: shopId,
      },
      { onConflict: "id", ignoreDuplicates: true },
    );
    if (error) throw new Error(error.message);
  } catch (e) {
    logger.error("[sofia] aviso do teto do mês não gravado", e, { shopId });
  }
}

/**
 * O áudio que chegou pode ser transcrito? Confere, antes de gastar: se a mensagem
 * já está gravada (reentrega do provedor), se a Sofia responde neste
 * estabelecimento e se cabe no teto. Dúvida ou erro de leitura = não transcreve: a
 * mensagem é gravada como áudio e a Sofia confere de novo ao responder.
 */
export async function podeTranscreverNaEntrada(
  shopId: string,
  conversaId: string,
  mensagemExterna: string,
): Promise<boolean> {
  const repetida = await supabaseAdmin
    .from("whatsapp_messages")
    .select("id")
    .eq("shop_id", shopId)
    .eq("external_id", mensagemExterna)
    .maybeSingle();
  if (repetida.error || repetida.data) return false;

  const loja = await supabaseAdmin
    .from("shops")
    .select("ai_auto_reply_enabled, ai_paused_until")
    .eq("id", shopId)
    .maybeSingle();
  if (!loja.data?.ai_auto_reply_enabled) return false;
  if (loja.data.ai_paused_until && new Date(loja.data.ai_paused_until) > new Date()) return false;

  const plano = await supabaseAdmin.rpc("brizu_recurso_liberado", {
    _shop_id: shopId,
    _feature: "whatsapp",
  });
  if (plano.data !== true) return false;

  return (await contarUsoDaIa("audio", shopId, conversaId)) === "liberado";
}
