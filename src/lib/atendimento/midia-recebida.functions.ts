// Server function: o que o cliente mandou pelo WhatsApp (áudio, foto, figurinha, vídeo ou documento), para a equipe abrir na conversa.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/logger";
import { conversaDaLoja } from "@/lib/atendimento/whatsapp-conversa-da-loja";

const MB = 1024 * 1024;
/** O arquivo vem em base64, um terço maior, dentro de um JSON. A leitura para no teto: o grande não chega inteiro à memória. */
const resposta = (megas: number) => Math.ceil((megas * MB * 4) / 3) + 64 * 1024;
/** Teto pelo que a mensagem diz ser; o que o arquivo É sai do conteúdo. */
const TETO = new Map([
  ["audio", 10 * MB],
  ["image", resposta(10)],
  ["sticker", resposta(10)],
  ["video", resposta(16)],
  ["document", resposta(16)],
]);
const PRAZO_MS = 20_000;

export const MIDIA_INDISPONIVEL =
  "Não foi possível buscar este arquivo. Tente de novo ou veja no WhatsApp do estabelecimento.";
export const MIDIA_MUITAS_VEZES = "Muitos arquivos em sequência. Aguarde um instante.";

function muitasVezes(limite: string, shopId: string) {
  logger.warn("[midia-recebida] recusado pelo limite", { limite, shopId });
  return new Error(MIDIA_MUITAS_VEZES);
}

export type MidiaRecebida =
  | {
      situacao: "aberta";
      tipo: "audio" | "foto" | "video" | "pdf";
      base64: string;
      mimeType: string;
    }
  /** o WhatsApp não entregou: expirou, foi apagado ou não achou (ele não diz qual) */
  | { situacao: "nao_entregue" }
  /** chegou, mas não é um tipo que mostramos */
  | { situacao: "nao_mostramos" };

/**
 * Busca no provedor, na hora, o arquivo de UMA mensagem recebida: nada é guardado e
 * nenhuma IA é chamada. A chave da mensagem vem do banco, nunca da tela, e só da
 * conversa já conferida com o estabelecimento e a equipe de quem pede. A conversa e a
 * mensagem são lidas com a SESSÃO da pessoa: quem o banco não deixa ler não abre. Mensagem
 * ou conversa apagada (prazo de 12 meses, pedido do titular) não tem chave: não abre mais.
 */
export const buscarMidiaRecebida = createServerFn({ method: "POST" })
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
  .handler(async ({ data, context }): Promise<MidiaRecebida> => {
    const { supabase, userId } = context;
    const conversa = await conversaDaLoja<{ id: string; shop_id: string; phone: string }>(
      supabase,
      userId,
      data.conversationId,
      data.shopId,
      "id, shop_id, phone",
    );
    // só o nome da conexão, fechado à sessão da pessoa, é lido pelo servidor
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [mensagem, loja] = await Promise.all([
      supabase
        .from("whatsapp_messages")
        .select("external_id, media_type, apagada_em")
        .eq("id", data.messageId)
        .eq("conversation_id", conversa.id)
        .eq("shop_id", conversa.shop_id)
        .eq("direction", "inbound")
        .maybeSingle(),
      supabaseAdmin
        .from("shops")
        .select("whatsapp_instance_name")
        .eq("id", conversa.shop_id)
        .maybeSingle(),
    ]);
    if (mensagem.error || loja.error) {
      logger.error("[midia-recebida] leitura falhou", {
        mensagem: mensagem.error?.code,
        conexao: loja.error?.code,
      });
      throw new Error(MIDIA_INDISPONIVEL);
    }
    // apagada para todos: o arquivo não volta, mesmo que o WhatsApp ainda o entregue
    const chave = mensagem.data?.apagada_em ? null : mensagem.data?.external_id;
    const dizSer = mensagem.data?.media_type ?? "";
    const bytes = TETO.get(dizSer);
    // só a conexão do próprio estabelecimento: o nome gravado sozinho não autoriza nada
    const { instanciaDaLoja } = await import("@/lib/atendimento/instancia-da-loja.server");
    const conexao = instanciaDaLoja(conversa.shop_id, loja.data?.whatsapp_instance_name);
    if (!chave || !bytes || !conexao) throw new Error(MIDIA_INDISPONIVEL);

    // conta separada: uma conversa cheia de fotos não tira a vez de quem quer ouvir um áudio
    const ehAudio = dizSer === "audio";
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    const limite = ehAudio
      ? await checkRateLimit(`wa:ouvir:user:${userId}`, 30, 60)
      : await checkRateLimit(`wa:ver:user:${userId}`, 60, 60);
    if (!limite.allowed) throw muitasVezes("por minuto", conversa.shop_id);

    const { baixarMidiaDoWhatsApp } = await import("@/lib/atendimento/stt.server");
    const { abrirArquivoRecebido } = await import("@/lib/atendimento/tipo-do-arquivo-recebido");
    const { vagaParaAbrirArquivo } = await import("@/lib/infra/vagas.server");
    const resultado = await vagaParaAbrirArquivo(userId, async (): Promise<MidiaRecebida> => {
      const midia = await baixarMidiaDoWhatsApp(
        conexao,
        { id: chave, remoteJid: `${conversa.phone}@s.whatsapp.net`, fromMe: false },
        ehAudio ? "audio/ogg" : "application/octet-stream",
        { ms: PRAZO_MS, bytes },
      );
      if (!midia.ok) {
        if (midia.motivo === "nao_entregue") return { situacao: "nao_entregue" };
        throw new Error(MIDIA_INDISPONIVEL);
      }
      if (ehAudio) {
        // o tipo vem do provedor: só áudio volta para a tela
        return /^audio\//i.test(midia.mimetype)
          ? { situacao: "aberta", tipo: "audio", base64: midia.base64, mimeType: midia.mimetype }
          : { situacao: "nao_mostramos" };
      }
      const aberto = abrirArquivoRecebido(Buffer.from(midia.base64, "base64"));
      if (!aberto) return { situacao: "nao_mostramos" };
      const { buffer, byteOffset, byteLength } = aberto.bytes;
      return {
        situacao: "aberta",
        tipo: aberto.tipo,
        base64: Buffer.from(buffer, byteOffset, byteLength).toString("base64"),
        mimeType: aberto.mimeType,
      };
    });
    if (!resultado) throw muitasVezes("ao mesmo tempo", conversa.shop_id);
    return resultado;
  });
