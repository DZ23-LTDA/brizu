// Server functions: envio de mídia/áudio do atendimento pelo WhatsApp.
//
// O PEDIDO de mídia mora no banco (migração 20261124002410,
// public.whatsapp_media_pedidos): abrir gera a chave lá, com no máximo um
// pedido aberto por (conversa, pessoa); enviar sobe o arquivo no caminho do
// pedido e o põe na fila de saída; descartar cancela no banco antes de apagar
// o arquivo. A tela nunca gera nem guarda a chave: ela pergunta ao banco.
import { AVISO_CONTA_SO_LEITURA } from "@/lib/comum/mensagem-de-erro";
import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { logger } from "@/lib/infra/logger";
import { whatsappMediaRetentionMetadata } from "@/lib/atendimento/whatsapp-media-retention";
import {
  assertWhatsAppMediaContent,
  decodeWhatsAppMediaBase64,
  WHATSAPP_MEDIA_MIME_TYPES,
  type WhatsAppMediaKind,
  type WhatsAppMediaMimeType,
} from "@/lib/atendimento/whatsapp-media-content";
import { conversaDaLoja } from "@/lib/atendimento/whatsapp-conversa-da-loja";
import { limparMetadados } from "@/lib/media/limpar-metadados";
import { limparVideo } from "@/lib/media/limpar-video";
import {
  ehRecusaPermanenteDaFila,
  MIDIA_RECUSADA_PELA_FILA,
} from "@/lib/atendimento/whatsapp-media-fila-erros";
import type { Database } from "@/integrations/supabase/types";

// ~10 MB de base64 ≈ ~7.5 MB binário. Limita custo/abuso de storage.
const MAX_BASE64_LEN = 10_485_760;
const MAX_BINARY_BYTES = 8_000_000;

/**
 * Recusas definitivas (a tela não oferece repetir): sem a posse da conversa;
 * pedido já descartado; pedido que não existe (ou não é de quem pede).
 */
export const MIDIA_SEM_POSSE = "Assuma a conversa para enviar arquivos.";
export const MIDIA_CANCELADA = "Este envio foi descartado. Anexe o arquivo de novo para enviar.";
export const MIDIA_PEDIDO_AUSENTE = "Este envio não existe mais. Anexe o arquivo de novo.";
/** O arquivo não é o deste envio (outro tipo, ou outro conteúdo já subido). */
export const MIDIA_OUTRO_ARQUIVO =
  "Este não é o arquivo deste envio. Escolha o mesmo arquivo ou descarte o envio.";
export const MIDIA_FOTO_RECUSADA =
  "Não conseguimos usar esta foto. Escolha outra, em JPEG, PNG ou WebP.";
export const MIDIA_VIDEO_RECUSADO =
  "Não conseguimos usar este arquivo. Escolha outro vídeo ou áudio, em MP4, de até 8 MB.";
const MIDIA_SEM_CONFIRMACAO = "Não foi possível confirmar o envio do arquivo agora. Tente de novo.";

/** Tipo da mensagem como o provedor manda (o "audio" da tela fica áudio). */
function tipoDaMensagem(kind: WhatsAppMediaKind, mime: string): WhatsAppMediaKind {
  if (kind === "audio") return "audio";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  return "document";
}

/** O Storage diz que o objeto já existe: repetição do mesmo pedido (caminho é do pedido). */
function jaExiste(mensagem: string): boolean {
  return /already exists|duplicate|resource already/i.test(mensagem);
}

/** O objeto que já está no bucket tem exatamente estes bytes? */
async function mesmoArquivoNoBucket(path: string, bytes: Uint8Array): Promise<boolean> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: existente, error } = await supabaseAdmin.storage
    .from("whatsapp-media")
    .download(path);
  // sem conseguir comparar, não confirma: a tela oferece repetir de novo
  if (error || !existente) throw new Error(MIDIA_SEM_CONFIRMACAO);
  return (
    (await impressaoSha256(new Uint8Array(await existente.arrayBuffer()))) ===
    (await impressaoSha256(bytes))
  );
}

/** SHA-256 em hexadecimal (Web Crypto: o mesmo no servidor e no navegador). */
export async function impressaoSha256(bytes: Uint8Array): Promise<string> {
  // cópia num ArrayBuffer próprio (o digest não aceita SharedArrayBuffer)
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function codigoDe(erro: unknown): string | undefined {
  return (erro as { code?: string } | null)?.code;
}

/**
 * Apaga o arquivo do pedido no bucket. Falha aqui não muda a resposta à
 * pessoa (o erro de negócio continua o mesmo): a retenção do bucket apaga depois.
 */
async function removerArquivoDoPedido(
  conv: { id: string; shop_id: string },
  pedidoId: string,
): Promise<void> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.storage
      .from("whatsapp-media")
      .remove([`${conv.shop_id}/${conv.id}/${pedidoId}`]);
  } catch {
    // a retenção do bucket apaga depois
  }
}

/**
 * Cancela no banco o próprio pedido (com a conversa e o pedido travados) e só
 * então apaga o arquivo dele. "enfileirado": o pedido já entrou na fila e o
 * arquivo fica.
 */
async function cancelarPedido(
  supabase: SupabaseClient<Database>,
  conv: { id: string; shop_id: string },
  pedidoId: string,
): Promise<"enfileirado" | "cancelado"> {
  const { data: estado, error } = await supabase.rpc("cancelar_pedido_de_midia_whatsapp", {
    _conversation_id: conv.id,
    _pedido_id: pedidoId,
  });
  if (codigoDe(error) === "42501") throw new Error(MIDIA_PEDIDO_AUSENTE);
  if (error || (estado !== "enfileirado" && estado !== "cancelado")) {
    // sem confirmação o pedido continua aberto: a tela oferece repetir
    throw new Error(MIDIA_SEM_CONFIRMACAO);
  }
  if (estado === "cancelado") await removerArquivoDoPedido(conv, pedidoId);
  return estado;
}

const AbrirSchema = z.object({
  conversationId: z.string().uuid(),
  // a loja que a tela está operando (a conversa tem de ser dela)
  shopId: z.string().uuid(),
  fileName: z.string().min(1).max(200),
  mimeType: z.enum(WHATSAPP_MEDIA_MIME_TYPES),
  kind: z.enum(["image", "video", "document", "audio"]),
  // impressão (SHA-256) do arquivo original escolhido
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  // mandar de novo, de propósito, um arquivo já enviado nesta conversa
  deNovo: z.boolean().optional(),
});

/**
 * Abre o pedido de mídia: a chave é gerada no banco. Se esta pessoa já tem um
 * pedido aberto nesta conversa, ele volta (novo = false) e a tela mostra
 * "Há um envio em preparo nesta conversa", em vez de criar uma segunda chave.
 */
export const openWhatsAppMediaRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => AbrirSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const conv = await conversaDaLoja<{ id: string; shop_id: string }>(
      supabase,
      userId,
      data.conversationId,
      data.shopId,
      "id, shop_id",
    );
    const { data: linhas, error } = await supabase.rpc("abrir_pedido_de_midia_whatsapp", {
      _conversation_id: conv.id,
      _file_name: data.fileName,
      _mime_type: data.mimeType,
      _media_type: tipoDaMensagem(data.kind, data.mimeType),
      _sha256: data.sha256,
      _de_novo: data.deNovo ?? false,
    });
    if (codigoDe(error) === "55000") throw new Error(MIDIA_SEM_POSSE);
    if (error?.message.includes("shop_is_read_only")) throw new Error(AVISO_CONTA_SO_LEITURA);
    const linha = linhas?.[0];
    if (error || !linha) {
      throw new Error("Não foi possível preparar o envio agora. Tente de novo.");
    }
    return {
      ok: true as const,
      pedidoId: linha.pedido_id,
      novo: linha.novo,
      // "enfileirado": o mesmo arquivo já foi para a fila nesta conversa
      estado: linha.pedido_estado as "aberto" | "enfileirado",
      fileName: linha.nome_do_arquivo,
      mimeType: linha.tipo_mime as WhatsAppMediaMimeType,
      kind: linha.tipo_midia as WhatsAppMediaKind,
      sha256: linha.impressao,
    };
  });

const MediaSchema = z.object({
  conversationId: z.string().uuid(),
  shopId: z.string().uuid(),
  // a chave do pedido, gerada no banco por openWhatsAppMediaRequest
  pedidoId: z.string().uuid(),
  // o arquivo FINAL (a imagem pode ter sido convertida depois de abrir o pedido)
  fileName: z.string().min(1).max(200),
  mimeType: z.enum(WHATSAPP_MEDIA_MIME_TYPES),
  // base64 (sem prefixo data:)
  dataBase64: z.string().min(10).max(MAX_BASE64_LEN),
  caption: z.string().max(1024).optional(),
});

export const sendWhatsAppMedia = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => MediaSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const enviado = { ok: true as const, queued: true as const, messageId: data.pedidoId };

    // a conversa é da loja da tela e quem envia é da equipe dela
    const conv = await conversaDaLoja<{
      id: string;
      shop_id: string;
      pipeline_status: string | null;
      assigned_to: string | null;
    }>(
      supabase,
      userId,
      data.conversationId,
      data.shopId,
      "id, shop_id, pipeline_status, assigned_to",
    );

    // o pedido é lido com a sessão de quem envia: a RLS só mostra o próprio,
    // da loja dele; o tipo do arquivo é o que foi aberto, não o que a tela diz
    const { data: pedido, error: pedidoErro } = await supabase
      .from("whatsapp_media_pedidos")
      .select("id, conversation_id, estado, media_type")
      .eq("id", data.pedidoId)
      .maybeSingle();
    if (pedidoErro) throw new Error(MIDIA_SEM_CONFIRMACAO);
    if (!pedido || pedido.conversation_id !== conv.id) throw new Error(MIDIA_PEDIDO_AUSENTE);
    if (pedido.estado === "enfileirado") return enviado;
    if (pedido.estado === "cancelado") throw new Error(MIDIA_CANCELADA);

    // Mesma regra do texto (enqueue_whatsapp_reply): só quem ASSUMIU a conversa
    // envia. A recusa só vale depois de resolvida no banco (cancelado de vez).
    if (conv.pipeline_status !== "human_active" || conv.assigned_to !== userId) {
      if ((await cancelarPedido(supabase, conv, pedido.id)) === "enfileirado") return enviado;
      throw new Error(MIDIA_SEM_POSSE);
    }

    /*
     * Mesmo motivo do sendWhatsAppReply, agravado: cada chamada aceita até
     * ~8 MB e grava no Storage. Sem freio, um laço enche o bucket
     * `whatsapp-media` além de queimar a cota do provedor.
     */
    try {
      const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
      const [byUser, byShop] = await Promise.all([
        checkRateLimit(`wa:media:user:${userId}`, 15, 60),
        checkRateLimit(`wa:media:shop:${conv.shop_id}`, 60, 60),
      ]);
      if (!byUser.allowed || !byShop.allowed) {
        throw new Error("rate_limited");
      }
    } catch {
      throw new Error("Muitos envios de mídia em sequência. Aguarde um instante.");
    }

    // Upload no Storage (privado), no caminho do PEDIDO: a fila monta o mesmo
    // caminho e só enfileira se o arquivo estiver lá.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const path = `${conv.shop_id}/${conv.id}/${pedido.id}`;
    // a família é a do pedido aberto; o tipo exato é o do arquivo final (a
    // imagem pode ter sido convertida depois de abrir), conferido nos bytes
    const kind = pedido.media_type as WhatsAppMediaKind;
    const { mimeType } = data;
    if (tipoDaMensagem(kind, mimeType) !== kind) throw new Error(MIDIA_OUTRO_ARQUIVO);
    let buffer = decodeWhatsAppMediaBase64(data.dataBase64);
    if (buffer.length > MAX_BINARY_BYTES) {
      throw new Error(`file_too_large: ${buffer.length} > ${MAX_BINARY_BYTES}`);
    }
    assertWhatsAppMediaContent({ bytes: buffer, mimeType, kind });
    // a foto sai sem localização nem aparelho
    if (mimeType.startsWith("image/")) {
      try {
        buffer = limparMetadados(buffer);
      } catch {
        throw new Error(MIDIA_FOTO_RECUSADA);
      }
    } else if (mimeType === "video/mp4" || mimeType === "audio/mp4") {
      // MOV com nome de MP4 também cai aqui
      try {
        buffer = limparVideo(buffer);
      } catch {
        throw new Error(MIDIA_VIDEO_RECUSADO);
      }
    }

    let upErrMsg: string | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const { error } = await supabaseAdmin.storage.from("whatsapp-media").upload(path, buffer, {
        contentType: mimeType,
        upsert: false,
        metadata: whatsappMediaRetentionMetadata(kind),
      });
      // já existe: o arquivo do pedido já subiu. Só vale como repetição se for
      // o MESMO arquivo; outro conteúdo sairia com os bytes antigos
      if (error && jaExiste(error.message)) {
        if (!(await mesmoArquivoNoBucket(path, buffer))) throw new Error(MIDIA_OUTRO_ARQUIVO);
        upErrMsg = null;
        break;
      }
      if (!error) {
        upErrMsg = null;
        break;
      }
      upErrMsg = error.message;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
    }
    if (upErrMsg) {
      // O registro é do servidor: a sessão da pessoa só lê whatsapp_message_logs (e, desde a 20261124003159, nem isso),
      // então gravar por ela era negado em silêncio e o aviso nunca existia. O shop_id é o da conversa já conferida
      // por conversaDaLoja (a loja da tela e a equipe dela), nunca o do corpo do pedido.
      try {
        const { error: logErro } = await supabaseAdmin.from("whatsapp_message_logs").insert({
          shop_id: conv.shop_id,
          conversation_id: conv.id,
          kind: "upload_failed",
          level: "error",
          source: "server_fn",
          payload: { path, mime: mimeType, size: buffer.length },
          error: upErrMsg,
        });
        if (logErro)
          logger.error("[whatsapp-media] não foi possível registrar upload_failed", logErro);
      } catch (e) {
        // falha de rede ao registrar não pode esconder o erro do upload, que é o que a pessoa precisa ver
        logger.error("[whatsapp-media] exceção ao registrar upload_failed", e);
      }
      throw new Error(`upload_failed: ${upErrMsg}`);
    }

    /*
     * Fila de saída atômica, como o texto: com a conversa e o pedido TRAVADOS,
     * confere a posse e o arquivo e grava mensagem 'queued' + evento + outbox,
     * passando o pedido para 'enfileirado'. O provedor fica com o worker (URL
     * assinada só na hora, trava durável, nada reenviado depois de incerto).
     */
    const { error: filaErro } = await supabase.rpc("enqueue_whatsapp_media", {
      _pedido_id: pedido.id,
      _mime_type: mimeType,
      _file_name: data.fileName,
      _caption: data.caption ?? undefined,
    });
    if (filaErro) {
      const codigo = codigoDe(filaErro);
      if (codigo === "55000" && /media request cancelled/.test(filaErro.message ?? "")) {
        // o Descartar cancelou o pedido enquanto o upload subia: o remove dele
        // rodou antes de o arquivo chegar, então o arquivo sai agora
        await removerArquivoDoPedido(conv, pedido.id);
        throw new Error(MIDIA_CANCELADA);
      }
      // posse perdida entre o upload e a fila: cancelado de vez no banco, e só
      // então o arquivo sai (uma repetição concorrente que já entrou fica)
      if (codigo === "55000") {
        if ((await cancelarPedido(supabase, conv, pedido.id)) === "enfileirado") return enviado;
        throw new Error(MIDIA_SEM_POSSE);
      }
      if (filaErro.message.includes("shop_is_read_only")) throw new Error(AVISO_CONTA_SO_LEITURA);
      if (codigo === "42501") throw new Error(MIDIA_PEDIDO_AUSENTE);
      // recusa definitiva da fila (22023, 23505): repetir não muda nada. Cancela
      // o pedido no banco (como o "Descartar") e só então o arquivo sai; se a
      // fila já o tiver aceito, o envio conta como feito
      if (ehRecusaPermanenteDaFila(codigo)) {
        if ((await cancelarPedido(supabase, conv, pedido.id)) === "enfileirado") return enviado;
        throw new Error(MIDIA_RECUSADA_PELA_FILA);
      }
      // falha passageira: o pedido continua aberto e o arquivo fica (repetir
      // o mesmo pedido o reaproveita)
      throw new Error("Não foi possível enviar o arquivo agora. Tente de novo.");
    }

    return enviado;
  });

const CancelSchema = z.object({
  conversationId: z.string().uuid(),
  shopId: z.string().uuid(),
  pedidoId: z.string().uuid(),
});

/**
 * "Descartar" da tela: resolve no banco. "enfileirado": o pedido já está na
 * fila (vai aparecer na conversa); "cancelado": nunca vai entrar, o arquivo
 * saiu, e um novo anexo abre outro pedido.
 */
export const cancelWhatsAppMediaRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => CancelSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    // a conversa é da loja da tela e quem pede é da equipe dela
    const conv = await conversaDaLoja<{ id: string; shop_id: string }>(
      supabase,
      userId,
      data.conversationId,
      data.shopId,
      "id, shop_id",
    );
    const estado = await cancelarPedido(supabase, conv, data.pedidoId);
    return { ok: true as const, estado };
  });
