import { soDoDonoAtual } from "@/lib/atendimento/conversa-do-dono-atual";
import { createServerFn } from "@tanstack/react-start";
import { ehMensagemDaProva } from "@/lib/atendimento/prova-do-numero";
import { mensagemParaONavegador } from "@/lib/infra/erro-para-o-navegador";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { aiChat } from "@/lib/sofia/ai/ai-router.server";
import { formatDateLocal } from "@/lib/comum/datetime";
import { primeiroNomeAoProvedor, semIdentidade } from "@/lib/sofia/sofia-apresentacao";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { recusaDaAnalise } from "@/lib/sofia/teto-da-ia.server";
import { lerFusoDaLoja } from "@/lib/loja/fuso-da-loja.server";
import { conversaDaLoja } from "@/lib/atendimento/whatsapp-conversa-da-loja";

const Input = z.object({
  conversation_id: z.string().uuid(),
  // a loja que a tela opera: a conversa tem de ser dela e quem chama, da equipe
  shop_id: z.string().uuid(),
  force: z.boolean().optional(),
});

type ConversaAnalise = {
  id: string;
  shop_id: string;
  phone: string;
  contact_name: string | null;
  client_id: string | null;
  ai_last_analyzed_at: string | null;
  ai_score: number | null;
  ai_temperature: string | null;
  ai_tier: string | null;
  ai_memory_summary: string | null;
};

const RATE_LIMIT_MIN = 10; // min minutes between analyses
// entre dois pedidos da pessoa (force): mais que uma chamada à IA leva, para o segundo não
// gastar de novo com o primeiro ainda em andamento
const INTERVALO_DO_PEDIDO_MS = 2 * 60_000;
const DEBOUNCE_MIN = 2; // min minutes since last inbound msg

type AiResult = {
  score: number;
  temperatura: "cold" | "warm" | "hot";
  tier: "bronze" | "silver" | "gold" | "black";
  resumo: string;
};

function extractJson(text: string): AiResult | null {
  // Try fenced block first, then first {...} blob
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = (fence?.[1] ?? text).trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end < start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    const score = Math.max(0, Math.min(100, Math.round(Number(parsed.score) || 0)));
    const temp = String(parsed.temperatura || "").toLowerCase();
    const tier = String(parsed.tier || "").toLowerCase();
    if (!["cold", "warm", "hot"].includes(temp)) return null;
    if (!["bronze", "silver", "gold", "black"].includes(tier)) return null;
    return {
      score,
      temperatura: temp as AiResult["temperatura"],
      tier: tier as AiResult["tier"],
      resumo: String(parsed.resumo || "").slice(0, 600),
    };
  } catch {
    return null;
  }
}

export const analyzeContactAI = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => Input.parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // 1. A conversa é da loja da tela e quem pede é da equipe dela, antes de
    // ler mensagens, cliente ou chamar a IA
    const conv = await conversaDaLoja<ConversaAnalise>(
      supabase,
      userId,
      data.conversation_id,
      data.shop_id,
      "id, shop_id, phone, contact_name, client_id, ai_last_analyzed_at, ai_score, ai_temperature, ai_tier, ai_memory_summary",
    );

    // 2. Pedido da pessoa: um por vez
    if (
      data.force &&
      conv.ai_last_analyzed_at &&
      Date.now() - new Date(conv.ai_last_analyzed_at).getTime() < INTERVALO_DO_PEDIDO_MS
    ) {
      return { ok: false, skipped: "pedida_ha_pouco" as const };
    }

    // Rate limit (10 min) unless forced
    if (!data.force && conv.ai_last_analyzed_at) {
      const elapsedMs = Date.now() - new Date(conv.ai_last_analyzed_at).getTime();
      if (elapsedMs < RATE_LIMIT_MIN * 60_000) {
        return {
          ok: true,
          skipped: "rate_limited" as const,
          ai: {
            score: conv.ai_score,
            temperatura: conv.ai_temperature,
            tier: conv.ai_tier,
            resumo: conv.ai_memory_summary,
          },
        };
      }
    }

    // quantas já foram apagadas na conversa, contadas antes de ler as mensagens (o horário não diz a ordem do commit)
    const contarApagadas = () =>
      supabase
        .from("whatsapp_messages")
        .select("apagada_em", { count: "exact", head: true })
        .eq("conversation_id", data.conversation_id)
        .eq("shop_id", data.shop_id)
        .not("apagada_em", "is", null);
    const antes = await contarApagadas();

    // 3. Load last 20 messages
    const { data: msgs, error: msgErr } = await supabase
      .from("whatsapp_messages")
      .select("direction, body, media_type, created_at")
      .eq("conversation_id", conv.id)
      .eq("shop_id", conv.shop_id)
      .order("created_at", { ascending: false })
      .limit(20);
    if (msgErr) throw new Error(msgErr.message);

    // 3448: a confirmação do número não conta como resposta
    const conversa = (msgs ?? []).filter((m) => !ehMensagemDaProva(m.body)).reverse();
    // quem usava o número antes não vai ao provedor (ficha a conferir ou conversa parada há muito)
    const { fichaAConferirDesde } = await import("@/lib/atendimento/ficha-a-conferir.server");
    const aConferirDesde = await fichaAConferirDesde(conv.client_id);
    const messages = soDoDonoAtual(conversa, aConferirDesde);
    if (messages.length === 0) {
      return { ok: false, skipped: "no_messages" as const };
    }

    // 4. Debounce: last inbound must be older than 2 min (unless forced)
    if (!data.force) {
      const lastInbound = [...messages].reverse().find((m) => m.direction === "inbound");
      if (lastInbound) {
        const sinceMs = Date.now() - new Date(lastInbound.created_at).getTime();
        if (sinceMs < DEBOUNCE_MIN * 60_000) {
          return { ok: true, skipped: "debounced" as const };
        }
      }
    }

    // 5. Optional client context
    const fuso = await lerFusoDaLoja(supabase, data.shop_id);
    let clientCtx = "";
    let nomeDaFicha: string | null = null;
    if (conv.client_id) {
      const { data: client } = await supabase
        .from("clients")
        .select(
          "name, total_completed, total_no_shows, total_canceled, reliability_score, loyalty_points, cashback_balance, created_at",
        )
        .eq("id", conv.client_id)
        .maybeSingle();
      if (client) {
        nomeDaFicha = client.name;
        // a ficha a conferir não descreve quem está escrevendo
        clientCtx = aConferirDesde
          ? "\nCLIENTE NO SISTEMA: cadastro a conferir pela equipe.\n"
          : `\nCLIENTE NO SISTEMA:\n- Nome: ${primeiroNomeAoProvedor(client.name)}\n` +
            `- Atendimentos concluídos: ${client.total_completed}\n` +
            `- No-shows: ${client.total_no_shows}\n` +
            `- Cancelamentos: ${client.total_canceled}\n` +
            `- Score de confiança: ${client.reliability_score}/100\n` +
            `- Pontos fidelidade: ${client.loyalty_points} | Cashback: R$ ${Number(client.cashback_balance).toFixed(2)}\n` +
            `- Cliente desde: ${formatDateLocal(client.created_at, fuso)}\n`;
      }
    } else {
      clientCtx = "\nCLIENTE NO SISTEMA: ainda não cadastrado (lead novo).\n";
    }

    // 6. Build conversation transcript
    const transcript = messages
      .map((m) => {
        const who = m.direction === "inbound" ? "Cliente" : "Empresa";
        const content = m.body?.trim() || (m.media_type ? `[${m.media_type}]` : "[vazio]");
        // ao provedor: sem o nome completo e sem o telefone (F27-4C)
        return `${who}: ${semIdentidade(content, [conv.contact_name, nomeDaFicha], conv.phone)}`;
      })
      .join("\n");

    const prompt = `Você é uma IA de inteligência de relacionamento de um negócio de beleza e bem-estar. Analise a conversa abaixo e classifique o contato.

${clientCtx}
CONVERSA (mais antiga → mais recente):
${transcript}

Responda APENAS com JSON válido, sem texto antes ou depois, neste formato exato:
{
  "score": <inteiro 0-100, quanto maior mais valioso/quente o contato>,
  "temperatura": "cold" | "warm" | "hot",
  "tier": "bronze" | "silver" | "gold" | "black",
  "resumo": "<2-3 frases em português sobre perfil, intenção e relacionamento>"
}

Critérios:
- score: intenção de compra + sentimento + urgência + valor histórico
- temperatura: hot = quer agendar/comprar agora; warm = interessado mas indeciso; cold = curiosidade ou desengajado
- tier: bronze (novo/casual), silver (recorrente), gold (fiel, gasto alto), black (VIP, defensor da marca)`;

    // 7. Grava a marca da análise ANTES de gastar a IA: se a gravação não acontece, a IA não
    // é chamada. A marca também segura o limite de 10 min para quem chamar logo em seguida, e
    // só entra se ainda é a que foi lida: de dois pedidos ao mesmo tempo, um só gasta a IA.
    // Com a chave de serviço (`authenticated` só tem SELECT em whatsapp_conversations), já
    // que o passo 1 conferiu a loja e a equipe.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const marcadaEm = new Date().toISOString();
    const marca = supabaseAdmin
      .from("whatsapp_conversations")
      .update({ ai_last_analyzed_at: marcadaEm })
      .eq("id", conv.id)
      .eq("shop_id", conv.shop_id);
    const { data: marcadas, error: erroDaMarca } = await (
      conv.ai_last_analyzed_at === null
        ? marca.is("ai_last_analyzed_at", null)
        : marca.eq("ai_last_analyzed_at", conv.ai_last_analyzed_at)
    ).select("id");
    if (erroDaMarca || marcadas.length === 0)
      return { ok: false, skipped: "sem_gravacao" as const };

    // Limite do dia do estabelecimento, depois da marca: pedidos juntos na mesma conversa contam um só
    const aviso = await recusaDaAnalise(conv.shop_id, fuso);
    if (aviso) {
      // nada foi analisado: devolve a marca (só se ainda é a deste pedido), senão a próxima tentativa fica barrada
      const { error: erroDaVolta } = await supabaseAdmin
        .from("whatsapp_conversations")
        .update({ ai_last_analyzed_at: conv.ai_last_analyzed_at })
        .eq("id", conv.id)
        .eq("shop_id", conv.shop_id)
        .eq("ai_last_analyzed_at", marcadaEm);
      if (erroDaVolta)
        logger.warn("[contact-ai] não devolveu a marca da análise recusada", {
          error: resumoDoErro(erroDaVolta),
        });
      return { ok: false, skipped: "limite" as const, aviso };
    }

    // 8. Call Lovable AI
    try {
      const result = await aiChat({
        messages: [{ role: "user", content: prompt }],
        task: "fast",
        feature: "contact_ai_analyze",
        shopId: conv.shop_id,
      });
      if (!result.ok) {
        return {
          ok: false,
          skipped: "ai_error" as const,
          error: mensagemParaONavegador(result.error),
        };
      }
      const text = result.text;

      const parsed = extractJson(text);
      if (!parsed) {
        return { ok: false, skipped: "parse_failed" as const, raw: text.slice(0, 300) };
      }

      // 9. Persist: só enquanto a marca é a deste pedido (resposta atrasada não sobrescreve
      // a análise mais nova)
      const { data: gravadas, error: updErr } = await supabaseAdmin
        .from("whatsapp_conversations")
        .update({
          ai_score: parsed.score,
          ai_temperature: parsed.temperatura,
          ai_tier: parsed.tier,
          ai_memory_summary: parsed.resumo,
          ai_last_analyzed_at: new Date().toISOString(),
        })
        .eq("id", conv.id)
        .eq("shop_id", conv.shop_id)
        .eq("ai_last_analyzed_at", marcadaEm)
        .select("id");

      if (updErr) throw new Error(updErr.message);
      if (gravadas.length === 0) return { ok: false, skipped: "sem_gravacao" as const };

      // apagada enquanto o modelo pensava: o resumo pode repetir o que saiu,
      // mesmo fora das 20 lidas. Conferido depois de gravar, para o apagamento no meio disso também zerar
      const depois = await contarApagadas();
      if (antes.error || depois.error || depois.count !== antes.count) {
        const { error: semLimpar } = await supabaseAdmin
          .from("whatsapp_conversations")
          .update({ ai_memory_summary: null })
          .eq("id", conv.id)
          .eq("shop_id", conv.shop_id);
        if (semLimpar) throw new Error(semLimpar.message);
        return { ok: false, skipped: "sem_gravacao" as const };
      }

      return { ok: true, ai: parsed };
    } catch (err) {
      return { ok: false, skipped: "ai_error" as const, error: mensagemParaONavegador(err) };
    }
  });
