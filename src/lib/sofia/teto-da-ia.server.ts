import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { idFixo } from "@/lib/infra/id-fixo.server";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit } from "@/lib/infra/rate-limit.server";
import { fichaPeloWhatsApp } from "@/lib/atendimento/ficha-pelo-whatsapp.server";
import {
  AVISO_GASTO_ACELERADO,
  AVISO_SEM_AUDIOS,
  AVISO_SEM_CONTATOS_NOVOS,
  AVISO_TETO_DO_MES,
  gastoAcelerado,
  mesDoTeto,
  PARTE_DE_QUEM_NAO_E_CLIENTE,
  TETOS_DA_IA,
  type UsoDaIa,
} from "@/lib/sofia/teto-da-ia";

const UMA_HORA_S = 3600;
/** O mês está na chave; a janela só precisa durar mais que ele para não zerar no meio. */
const JANELA_DO_MES_S = 32 * 24 * UMA_HORA_S;
/** O gasto do mês é conferido a cada tantos usos, para não gravar o mesmo aviso a cada resposta. */
const USOS_ENTRE_CONFERENCIAS = 50;

/** "indisponivel" = o contador não respondeu: sem saber o gasto, a IA não é chamada. */
type Teto = "liberado" | "conversa" | "nao_clientes" | "estabelecimento" | "indisponivel";

/**
 * Já teve atendimento concluído aqui? Só reservar não basta: a reserva falsa também cria
 * ficha. Falha de leitura não é "não": null deixa a pessoa fora da cota de quem é novo, para
 * não barrar cliente antigo. Os outros limites continuam valendo para ela.
 */
async function jaFoiAtendido(shopId: string, conversaId: string): Promise<boolean | null> {
  const conversa = await supabaseAdmin
    .from("whatsapp_conversations")
    .select("phone")
    .eq("id", conversaId)
    .eq("shop_id", shopId)
    .maybeSingle();
  if (conversa.error) return null;
  if (!conversa.data?.phone) return false;
  const { ficha, erro } = await fichaPeloWhatsApp(shopId, conversa.data.phone);
  if (erro) return null;
  if (!ficha) return false;
  const { data, error } = await supabaseAdmin
    .from("appointments")
    .select("id")
    .eq("shop_id", shopId)
    .eq("client_id", ficha.id)
    .eq("status", "completed")
    .limit(1);
  return error ? null : data.length > 0;
}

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
  for (const [chave, limite, janela] of [
    [`conversa:${conversaId}`, teto.porConversaNaHora, UMA_HORA_S],
    [`conversa-dia:${conversaId}`, teto.porConversaNoDia, 24 * UMA_HORA_S],
  ] as const) {
    const daConversa = await checkRateLimit(`sofia-wa:${uso}:${chave}`, limite, janela);
    // contagem zero é a marca de erro do checkRateLimit
    if (!daConversa.allowed) return daConversa.count === 0 ? "indisponivel" : "conversa";
  }
  if ((await jaFoiAtendido(shopId, conversaId)) === false) {
    const deNovos = await checkRateLimit(
      `sofia-wa:${uso}:mes-nao-clientes:${shopId}:${mesDoTeto(agora)}`,
      Math.floor(teto.porEstabelecimentoNoMes * PARTE_DE_QUEM_NAO_E_CLIENTE),
      JANELA_DO_MES_S,
    );
    if (!deNovos.allowed) {
      if (deNovos.count === 0) return "indisponivel";
      // só pelas respostas: no limite dos áudios ela ainda responde por texto
      if (uso === "resposta")
        await avisarUmaVezNoMes(shopId, agora, AVISO_SEM_CONTATOS_NOVOS, {
          title: "A Sofia parou de responder contatos novos até o fim do mês",
          message:
            "Quem já é cliente continua sendo atendido por ela. As conversas novas estão chegando para a equipe.",
        });
      return "nao_clientes";
    }
  }
  const doMes = await checkRateLimit(
    `sofia-wa:${uso}:mes:${shopId}:${mesDoTeto(agora)}`,
    teto.porEstabelecimentoNoMes,
    JANELA_DO_MES_S,
  );
  if (doMes.allowed) {
    if (
      doMes.count % USOS_ENTRE_CONFERENCIAS === 0 &&
      gastoAcelerado(doMes.count, teto.porEstabelecimentoNoMes, agora)
    ) {
      await avisarUmaVezNoMes(shopId, agora, AVISO_GASTO_ACELERADO, {
        title: "A Sofia está gastando rápido demais",
        message: `O estabelecimento já usou ${Math.round((doMes.count / teto.porEstabelecimentoNoMes) * 100)}% das ${uso === "audio" ? "transcrições de áudio" : "respostas"} do mês, mais que o dobro do esperado até hoje. Confira se há mensagens falsas.`,
      });
    }
    return "liberado";
  }
  if (doMes.count === 0) return "indisponivel";
  if (uso === "audio")
    await avisarUmaVezNoMes(shopId, agora, AVISO_SEM_AUDIOS, {
      title: "A Sofia parou de ouvir áudios até o fim do mês",
      message: "Por texto ela continua respondendo. Quem manda áudio está chegando para a equipe.",
    });
  else
    await avisarUmaVezNoMes(shopId, agora, AVISO_TETO_DO_MES, {
      title: "A Sofia atingiu o limite do mês",
      message: "Até o fim do mês, as conversas do WhatsApp vão direto para a equipe.",
    });
  return "estabelecimento";
}

/** Um aviso de cada tipo por mês. Falha aqui não muda o atendimento. */
async function avisarUmaVezNoMes(
  shopId: string,
  agora: Date,
  tipo: string,
  texto: { title: string; message: string },
): Promise<void> {
  try {
    const { error } = await supabaseAdmin.from("platform_notifications").upsert(
      {
        // conversas que passam do teto juntas gravam um aviso só
        id: idFixo(`${tipo}:${shopId}:${mesDoTeto(agora)}`),
        kind: tipo,
        severity: "warning",
        ...texto,
        source_shop_id: shopId,
      },
      { onConflict: "id", ignoreDuplicates: true },
    );
    if (error) throw new Error(error.message);
  } catch (e) {
    logger.error("[sofia] aviso do mês não gravado", e, { shopId, tipo });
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
