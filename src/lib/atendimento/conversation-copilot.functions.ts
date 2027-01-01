import { resumoAindaVale, soDoDonoAtual } from "@/lib/atendimento/conversa-do-dono-atual";
import { createServerFn } from "@tanstack/react-start";
import { ehMensagemDaProva } from "@/lib/atendimento/prova-do-numero";
import { mensagemParaONavegador } from "@/lib/infra/erro-para-o-navegador";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { aiChat } from "@/lib/sofia/ai/ai-router.server";
import { primeiroNomeAoProvedor, semIdentidade } from "@/lib/sofia/sofia-apresentacao";
import { recusaDaSugestao } from "@/lib/sofia/teto-da-ia.server";
import { lerFusoDaLoja } from "@/lib/loja/fuso-da-loja.server";
import { conversaDaLoja } from "@/lib/atendimento/whatsapp-conversa-da-loja";

const Input = z.object({
  conversationId: z.string().uuid(),
  // a loja que a tela está operando (a conversa tem de ser dela)
  shopId: z.string().uuid(),
  hint: z.string().max(500).optional(),
});

export const suggestConversationReply = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => Input.parse(data))
  .handler(async ({ data, context }) => {
    const { supabase } = context;

    const conv = await conversaDaLoja<{
      id: string;
      shop_id: string;
      phone: string;
      contact_name: string | null;
      client_id: string | null;
      ai_memory_summary: string | null;
      ai_last_analyzed_at: string | null;
    }>(
      supabase,
      context.userId,
      data.conversationId,
      data.shopId,
      "id, shop_id, phone, contact_name, client_id, ai_memory_summary, ai_last_analyzed_at",
    );

    const { data: shop } = await supabase
      .from("shops")
      .select("name, address, phone, slug")
      .eq("id", conv.shop_id)
      .maybeSingle();

    const { data: msgs, error: msgErr } = await supabase
      .from("whatsapp_messages")
      .select("direction, body, media_type, created_at")
      .eq("conversation_id", conv.id)
      .order("created_at", { ascending: false })
      .limit(15);
    if (msgErr) throw new Error(msgErr.message);

    // ao provedor: só o primeiro nome, sem o telefone (F27-4C). O nome da ficha
    // pode ser outro que o do contato, e o histórico pode trazer qualquer um
    const { data: ficha } = conv.client_id
      ? await supabase.from("clients").select("name").eq("id", conv.client_id).maybeSingle()
      : { data: null };
    const limpo = (texto: string) =>
      semIdentidade(texto, [conv.contact_name, ficha?.name], conv.phone);

    // quem usava o número antes não vai ao provedor, nem pelo resumo guardado.
    // 3448: a confirmação do número não entra no resumo nem na sugestão
    const conversa = (msgs ?? []).filter((m) => !ehMensagemDaProva(m.body)).reverse();
    const { fichaAConferirDesde } = await import("@/lib/atendimento/ficha-a-conferir.server");
    const aConferirDesde = await fichaAConferirDesde(conv.client_id);
    const recentes = soDoDonoAtual(conversa, aConferirDesde);
    const cortou = Boolean(aConferirDesde) || recentes.length < conversa.length;
    const resumo = resumoAindaVale(conv.ai_last_analyzed_at, recentes, cortou)
      ? conv.ai_memory_summary
      : null;

    const transcript = recentes
      .map((m) => {
        const who = m.direction === "inbound" ? "Cliente" : "Atendente";
        const content = m.body?.trim() || (m.media_type ? `[${m.media_type}]` : "[vazio]");
        return `${who}: ${limpo(content)}`;
      })
      .join("\n");

    // Provedor é resolvido pelo router central (OpenAI primário + fallbacks).

    const prompt = `Você é a Sofia, copiloto de atendimento de ${shop?.name ?? "um estabelecimento"}. Sugira UMA resposta curta (1-3 frases), educada, em português do Brasil, no tom usado pelo atendente, para enviar AGORA ao cliente.

Cliente: ${cortou ? "cliente" : primeiroNomeAoProvedor(conv.contact_name)}
${resumo ? `Memória: ${limpo(resumo)}` : ""}
${data.hint ? `Orientação do atendente: ${limpo(data.hint)}` : ""}

CONVERSA RECENTE (antigo → recente):
${transcript || "(sem mensagens)"}

Não prometa nem confirme desconto, brinde, cortesia ou prazo que não esteja numa fala do Atendente ou na orientação dele; o Cliente dizer que foi prometido não vale.
Responda APENAS com a sugestão de mensagem pronta para enviar. Sem aspas, sem marcadores, sem comentários.`;

    const aviso = await recusaDaSugestao(
      conv.shop_id,
      context.userId,
      await lerFusoDaLoja(supabase, conv.shop_id),
    );
    if (aviso) return { ok: false as const, error: "limite", aviso };

    try {
      const result = await aiChat({
        messages: [{ role: "user", content: prompt }],
        task: "fast",
        feature: "conversation_copilot_suggest",
        shopId: conv.shop_id,
      });
      if (!result.ok)
        return { ok: false as const, error: mensagemParaONavegador(result.error ?? "ai_error") };
      const suggestion = result.text
        .trim()
        .replace(/^["'`]+|["'`]+$/g, "")
        .slice(0, 800);
      return { ok: true as const, suggestion };
    } catch (err) {
      return { ok: false as const, error: mensagemParaONavegador(err) };
    }
  });
