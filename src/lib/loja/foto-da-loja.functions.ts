/**
 * Enviar logotipo, capa e foto da galeria, e remover foto da galeria. Só o servidor grava no balde shop-assets
 * (20261124003438): ele corta os metadados (localização, aparelho) antes de guardar, porque o que o navegador
 * faz não vale para quem fala direto com o Storage.
 *
 * Tudo entra em <loja>/assistente/: o que não virar logotipo, capa ou galeria a faxina diária apaga.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { bytesDoBase64 } from "@/lib/conta/foto-de-perfil";
import { logger } from "@/lib/infra/logger";
import { extensaoDaFoto } from "@/lib/loja/fotos-assistente";
import { fotoEmUso } from "@/lib/loja/onde-ha-foto";
import {
  MEDIA_BUCKET_UPLOAD_LIMIT_BYTES,
  validateImageUploadBytes,
} from "@/lib/media/image-upload-boundary";
import { limparMetadados } from "@/lib/media/limpar-metadados";
import type { TypedSupabase } from "@/lib/plataforma/platform-auth.server";

const BUCKET = "shop-assets";
const MAX_BYTES = MEDIA_BUCKET_UPLOAD_LIMIT_BYTES[BUCKET];
const NAO_SALVOU = "Não conseguimos salvar a foto agora. Tente de novo.";

const idDaLoja = z
  .string()
  .uuid()
  .transform((id) => id.toLowerCase());

const envio = z.object({
  shopId: idDaLoja,
  destino: z.enum(["logo", "cover", "galeria"]),
  fotoBase64: z
    .string()
    .min(1)
    .max(Math.ceil(MAX_BYTES / 3) * 4),
  // só da galeria
  legenda: z.string().max(500, "A legenda pode ter até 500 letras.").nullable().default(null),
  ordem: z.number().int().min(0).default(0),
});

async function exigirGestao(supabase: TypedSupabase, userId: string, shopId: string) {
  const { data, error } = await supabase.rpc("is_shop_manager", {
    _shop_id: shopId,
    _user_id: userId,
  });
  if (error) throw new Error("Não conseguimos conferir seu acesso agora. Tente de novo.");
  if (data !== true) throw new Error("Só a gestão do estabelecimento troca as fotos.");
}

async function apagarArquivo(caminho: string): Promise<boolean> {
  const { error } = await supabaseAdmin.storage.from(BUCKET).remove([caminho]);
  if (error) logger.error("[foto-da-loja] arquivo não foi apagado", { erro: error.message });
  return !error;
}

export const enviarFotoDaLoja = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => envio.parse(d))
  .handler(async ({ data, context }): Promise<{ caminho: string }> => {
    const { supabase, userId } = context;
    await exigirGestao(supabase, userId, data.shopId);
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    const limite = await checkRateLimit(`foto-da-loja:${data.shopId}`, 120, 3600);
    if (!limite.allowed)
      throw new Error("Muitas fotos em pouco tempo. Espere um pouco e tente de novo.");

    let foto: Uint8Array;
    let mime: string;
    try {
      const bytes = bytesDoBase64(data.fotoBase64) ?? new Uint8Array();
      mime = validateImageUploadBytes(bytes, { maxBytes: MAX_BYTES }).mime;
      foto = limparMetadados(bytes);
    } catch (e) {
      logger.warn("[foto-da-loja] envio recusado", { motivo: e instanceof Error ? e.message : "" });
      throw new Error("Não conseguimos usar esta foto. Escolha outra, em JPEG, PNG ou WebP.");
    }

    const caminho = `${data.shopId}/assistente/${data.destino}-${crypto.randomUUID()}.${extensaoDaFoto(mime)}`;
    const { error } = await supabaseAdmin.storage
      .from(BUCKET)
      .upload(caminho, foto, { contentType: mime, upsert: false, cacheControl: "3600" });
    if (error) {
      logger.error("[foto-da-loja] falha ao gravar", { erro: error.message });
      throw new Error(NAO_SALVOU);
    }
    if (data.destino === "galeria") {
      // pela sessão de quem envia: plano vencido e papel são conferidos pelo banco
      const { error: erroDaLinha } = await supabase.from("shop_photos").insert({
        shop_id: data.shopId,
        storage_path: caminho,
        caption: data.legenda?.trim() || null,
        sort_order: data.ordem,
      });
      if (erroDaLinha) {
        logger.warn("[foto-da-loja] foto não entrou na galeria", { codigo: erroDaLinha.code });
        await apagarArquivo(caminho);
        throw new Error(NAO_SALVOU);
      }
    }
    return { caminho };
  });

export const removerFotoDaGaleria = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ shopId: idDaLoja, fotoId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<{ arquivoApagado: boolean }> => {
    const { supabase, userId } = context;
    await exigirGestao(supabase, userId, data.shopId);
    // a linha sai pela sessão, e só se for desta loja; o arquivo, só depois dela
    const { data: apagadas, error } = await supabase
      .from("shop_photos")
      .delete()
      .eq("id", data.fotoId)
      .eq("shop_id", data.shopId)
      .select("storage_path");
    if (error) throw new Error("Não conseguimos remover a foto agora. Tente de novo.");
    if (!apagadas?.length)
      throw new Error("Esta foto não está mais na galeria. Atualize a página.");
    const caminho = apagadas[0]!.storage_path;
    if (!caminho) return { arquivoApagado: true };

    // o mesmo arquivo pode ser logotipo, capa ou outra foto (é assim nas importadas), de qualquer estabelecimento: a
    // pasta das importadas leva o apelido do endereço, que pode ter mudado de dono
    let emUso: boolean;
    try {
      emUso = await fotoEmUso(supabaseAdmin, caminho);
    } catch {
      return { arquivoApagado: false };
    }
    // fica de propósito, não há sobra a avisar
    if (emUso) return { arquivoApagado: true };
    const { data: loja } = await supabaseAdmin
      .from("shops")
      .select("slug")
      .eq("id", data.shopId)
      .maybeSingle();
    if (!loja) return { arquivoApagado: false };
    // storage_path é gravado pela sessão: só apaga dentro das pastas desta loja
    const daLoja =
      !caminho.includes("..") &&
      [`${data.shopId}/`, `gallery/${data.shopId}/`, `imports/appbarber/${loja.slug}/`].some(
        (pasta) => caminho.startsWith(pasta),
      );
    return { arquivoApagado: daLoja && (await apagarArquivo(caminho)) };
  });
