// Server function: o áudio que o cliente mandou pelo WhatsApp, para a equipe ouvir na conversa.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { conversaDaLoja } from "@/lib/atendimento/whatsapp-conversa-da-loja";

/** Cerca de 7,5 MB de áudio. A leitura para no teto: o arquivo grande não chega inteiro à memória. */
const LIMITE = { ms: 20_000, bytes: 10 * 1024 * 1024 };

export const AUDIO_NAO_ENTREGUE =
  "O WhatsApp não entregou este áudio: ele pode ter expirado ou sido apagado. Se não abrir numa nova tentativa, peça ao cliente para mandar de novo.";
export const AUDIO_INDISPONIVEL =
  "Não foi possível buscar este áudio. Ouça no WhatsApp do estabelecimento.";
export const AUDIO_MUITAS_VEZES = "Muitos áudios em sequência. Aguarde um instante.";

/**
 * Busca no provedor, na hora, o áudio de UMA mensagem recebida: nada é guardado e
 * nenhuma IA é chamada. A chave da mensagem vem do banco, nunca da tela, e só da
 * conversa já conferida com o estabelecimento e a equipe de quem pede. A conversa e a
 * mensagem são lidas com a SESSÃO da pessoa: quem o banco não deixa ler não ouve.
 */
export const buscarAudioRecebido = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) =>
    z
      .object({
        conversationId: z.string().uuid(),
        shopId: z.string().uuid(),
        messageId: z.string().uuid(),
      })
      .strict()
      .parse(data),
  )
  .handler(async ({ data, context }): Promise<{ base64: string; mimeType: string }> => {
    const { supabase, userId } = context;
    const conversa = await conversaDaLoja<{ id: string; shop_id: string; phone: string }>(
      supabase,
      userId,
      data.conversationId,
      data.shopId,
      "id, shop_id, phone",
    );
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    if (!(await checkRateLimit(`wa:ouvir:user:${userId}`, 30, 60)).allowed) {
      throw new Error(AUDIO_MUITAS_VEZES);
    }

    // só o nome da conexão, fechado à sessão da pessoa, é lido pelo servidor
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [mensagem, loja] = await Promise.all([
      supabase
        .from("whatsapp_messages")
        .select("external_id, apagada_em")
        .eq("id", data.messageId)
        .eq("conversation_id", conversa.id)
        .eq("shop_id", conversa.shop_id)
        .eq("direction", "inbound")
        .eq("media_type", "audio")
        .maybeSingle(),
      supabaseAdmin
        .from("shops")
        .select("whatsapp_instance_name")
        .eq("id", conversa.shop_id)
        .maybeSingle(),
    ]);
    // apagada para todos: o áudio não volta, mesmo que o WhatsApp ainda o entregue
    const chave = mensagem.data?.apagada_em ? null : mensagem.data?.external_id;
    // só a conexão do próprio estabelecimento: o nome gravado sozinho não autoriza nada
    const { instanciaDaLoja } = await import("@/lib/atendimento/instancia-da-loja.server");
    const conexao = instanciaDaLoja(conversa.shop_id, loja.data?.whatsapp_instance_name);
    if (!chave || !conexao) throw new Error(AUDIO_INDISPONIVEL);

    const { baixarMidiaDoWhatsApp } = await import("@/lib/atendimento/stt.server");
    const audio = await baixarMidiaDoWhatsApp(
      conexao,
      { id: chave, remoteJid: `${conversa.phone}@s.whatsapp.net`, fromMe: false },
      "audio/ogg",
      LIMITE,
    );
    if (!audio.ok) {
      throw new Error(audio.motivo === "nao_entregue" ? AUDIO_NAO_ENTREGUE : AUDIO_INDISPONIVEL);
    }
    // o tipo vem do provedor: só áudio volta para a tela
    if (!/^audio\//i.test(audio.mimetype)) {
      throw new Error(AUDIO_INDISPONIVEL);
    }
    return { base64: audio.base64, mimeType: audio.mimetype };
  });
