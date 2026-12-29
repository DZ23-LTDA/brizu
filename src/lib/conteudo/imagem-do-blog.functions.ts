/** Capa e imagem de compartilhamento do blog: a equipe da plataforma envia o arquivo, e o servidor limpa e guarda. */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { apagarCaminhos } from "@/lib/conta/foto-de-perfil.server";
import { logger } from "@/lib/infra/logger";
import { extensaoDaFoto } from "@/lib/loja/fotos-assistente";
import { fotoLimpa } from "@/lib/media/foto-limpa";
import { MEDIA_BUCKET_UPLOAD_LIMIT_BYTES } from "@/lib/media/image-upload-boundary";
import { createOptimizedSignedImageUrl } from "@/lib/media/storage-image-delivery";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

const BUCKET = "blog-covers";
const MAX_BYTES = MEDIA_BUCKET_UPLOAD_LIMIT_BYTES[BUCKET];
/** O mesmo prazo das capas que a Sofia gera. */
const CINCO_ANOS = 60 * 60 * 24 * 365 * 5;
const NAO_SALVOU = "Não conseguimos salvar a imagem agora. Tente de novo.";

export const enviarImagemDoBlog = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        fotoBase64: z
          .string()
          .min(1)
          .max(Math.ceil(MAX_BYTES / 3) * 4),
      })
      .parse(d),
  )
  .handler(async ({ data, context }): Promise<{ url: string }> => {
    await assertSuperAdmin(context);
    const { foto, mime } = fotoLimpa(data.fotoBase64, MAX_BYTES);
    const caminho = `painel-${crypto.randomUUID()}.${extensaoDaFoto(mime)}`;
    const { error } = await supabaseAdmin.storage
      .from(BUCKET)
      .upload(caminho, foto, { contentType: mime, upsert: false, cacheControl: "31536000" });
    if (error) {
      logger.error("[imagem-do-blog] falha ao gravar", { erro: resumoDoErro(error) });
      throw new Error(NAO_SALVOU);
    }
    const url = await createOptimizedSignedImageUrl({
      storage: supabaseAdmin.storage,
      bucket: BUCKET,
      path: caminho,
      expiresIn: CINCO_ANOS,
    });
    if (!url) {
      await apagarCaminhos(BUCKET, [caminho]);
      throw new Error(NAO_SALVOU);
    }
    return { url };
  });
