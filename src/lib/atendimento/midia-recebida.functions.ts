// Server function: áudio, foto, figurinha, vídeo ou documento da conversa do WhatsApp, recebido ou enviado, para a equipe abrir.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/logger";
import { VISUALIZACAO_UNICA } from "@/lib/atendimento/evolution-message-parse";
import { WHATSAPP_MEDIA_MIME_TYPES } from "@/lib/atendimento/whatsapp-media-content";
import { parseWhatsAppMediaReference } from "@/lib/atendimento/whatsapp-media-reference";
import { conversaDaLoja } from "@/lib/atendimento/whatsapp-conversa-da-loja";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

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

/** O caminho do arquivo que o painel enviou, só dentro da pasta desta conversa. */
function arquivoGuardado(referencia: string | null | undefined, shopId: string, convId: string) {
  const lida = parseWhatsAppMediaReference(referencia);
  if (lida.kind !== "storage" || lida.reference.shopId !== shopId) return null;
  return lida.reference.path.startsWith(`${shopId}/${convId}/`) ? lida.reference.path : null;
}

/** Tipo e localização já foram conferidos no envio. Passado o prazo de guarda (14 a 90 dias), não existe mais. */
async function abrirGuardado(caminho: string): Promise<MidiaRecebida> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.storage.from("whatsapp-media").download(caminho);
  if (error || !data) {
    if (/object not found/i.test(error?.message ?? "")) return { situacao: "nao_entregue" };
    logger.error("[midia-recebida] arquivo enviado não lido", { erro: resumoDoErro(error) });
    throw new Error(MIDIA_INDISPONIVEL);
  }
  const mimeType = WHATSAPP_MEDIA_MIME_TYPES.find((m) => m === data.type);
  if (!mimeType) return { situacao: "nao_mostramos" };
  const tipo = ({ image: "foto", video: "video", audio: "audio", application: "pdf" } as const)[
    mimeType.split("/")[0] as "image" | "video" | "audio" | "application"
  ];
  const base64 = Buffer.from(await data.arrayBuffer()).toString("base64");
  return { situacao: "aberta", tipo, base64, mimeType };
}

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
 * Busca, na hora, o arquivo de UMA mensagem (no WhatsApp; o enviado pelo painel, no nosso Storage): nada é guardado e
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
        .select("external_id, media_type, media_url, direction, body, apagada_em")
        .eq("id", data.messageId)
        .eq("conversation_id", conversa.id)
        .eq("shop_id", conversa.shop_id)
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
    if (mensagem.data?.body === VISUALIZACAO_UNICA) return { situacao: "nao_mostramos" };
    // apagada para todos: o arquivo não volta, nem o guardado aqui nem o que o WhatsApp ainda entregue
    const apagada = !!mensagem.data?.apagada_em;
    const chave = apagada ? null : mensagem.data?.external_id;
    const dizSer = mensagem.data?.media_type ?? "";
    const bytes = TETO.get(dizSer);
    // só a conexão do próprio estabelecimento: o nome gravado sozinho não autoriza nada
    const { instanciaDaLoja } = await import("@/lib/atendimento/instancia-da-loja.server");
    const conexao = instanciaDaLoja(conversa.shop_id, loja.data?.whatsapp_instance_name);
    const enviado = mensagem.data?.direction === "outbound";
    const guardado =
      enviado && !apagada
        ? arquivoGuardado(mensagem.data?.media_url, conversa.shop_id, conversa.id)
        : null;
    if (!bytes || !(guardado || (chave && conexao))) throw new Error(MIDIA_INDISPONIVEL);

    // conta separada: uma conversa cheia de fotos não tira a vez de quem quer ouvir um áudio
    const ehAudio = dizSer === "audio";
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    const limite = ehAudio
      ? await checkRateLimit(`wa:ouvir:user:${userId}`, 30, 60)
      : await checkRateLimit(`wa:ver:user:${userId}`, 60, 60);
    if (!limite.allowed) throw muitasVezes("por minuto", conversa.shop_id);

    const { baixarMidiaDoWhatsApp } = await import("@/lib/atendimento/stt.server");
    const { abrirArquivoRecebido, limparAudioRecebido } =
      await import("@/lib/atendimento/tipo-do-arquivo-recebido");
    const { vagaParaAbrirArquivo } = await import("@/lib/infra/vagas.server");
    const resultado = await vagaParaAbrirArquivo(userId, async (): Promise<MidiaRecebida> => {
      if (guardado) return abrirGuardado(guardado);
      if (!chave || !conexao) throw new Error(MIDIA_INDISPONIVEL);
      const midia = await baixarMidiaDoWhatsApp(
        conexao,
        { id: chave, remoteJid: `${conversa.phone}@s.whatsapp.net`, fromMe: enviado },
        ehAudio ? "audio/ogg" : "application/octet-stream",
        { ms: PRAZO_MS, bytes },
      );
      if (!midia.ok) {
        if (midia.motivo === "nao_entregue") return { situacao: "nao_entregue" };
        throw new Error(MIDIA_INDISPONIVEL);
      }
      if (ehAudio) {
        // o tipo vem do provedor: só áudio volta para a tela
        const limpo = /^audio\//i.test(midia.mimetype)
          ? limparAudioRecebido(Buffer.from(midia.base64, "base64"))
          : null;
        return limpo
          ? {
              situacao: "aberta",
              tipo: "audio",
              base64: Buffer.from(limpo).toString("base64"),
              mimeType: midia.mimetype,
            }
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
