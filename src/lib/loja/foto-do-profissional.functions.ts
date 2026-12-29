/**
 * Foto do profissional posta pela dona ou pela sócia, que são quem edita a ficha. Vai para o mesmo balde público da foto que o próprio profissional põe, numa
 * pasta com o id da ficha, e `photo_url` guarda só o caminho. A foto do próprio profissional continua valendo antes.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  BUCKET_DA_FOTO,
  CAMINHO_OPACO,
  MAX_BYTES_DA_FOTO,
  bytesDoBase64,
  caminhoDaFoto,
  novoNomeDaFoto,
  validarWebpDaFoto,
} from "@/lib/conta/foto-de-perfil";
import { apagarCaminhos } from "@/lib/conta/foto-de-perfil.server";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

const BUCKET = BUCKET_DA_FOTO.profissional;
const NAO_SALVOU = "Não conseguimos salvar a foto agora. Tente de novo.";
const id = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());

const envio = z.object({
  shopId: id,
  professionalId: id,
  /** null tira a foto */
  webpBase64: z
    .string()
    .min(1)
    .max(Math.ceil((MAX_BYTES_DA_FOTO * 4) / 3) + 4)
    .nullable(),
});

export const salvarFotoDoProfissional = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => envio.parse(d))
  .handler(async ({ data, context }): Promise<{ ok: true }> => {
    const { supabase, userId } = context;
    // a mesma régua da escrita em professionals no banco; a gerência só ativa e desativa
    const { data: podeEditar, error: erroDoPapel } = await supabase.rpc("is_shop_owner", {
      _shop_id: data.shopId,
      _user_id: userId,
    });
    if (erroDoPapel) throw new Error("Não conseguimos conferir seu acesso agora. Tente de novo.");
    if (podeEditar !== true) throw new Error("Só a dona ou a sócia troca a foto do profissional.");
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    const limite = await checkRateLimit(`foto-do-profissional:${data.shopId}`, 120, 3600);
    if (!limite.allowed)
      throw new Error("Muitas fotos em pouco tempo. Espere um pouco e tente de novo.");

    // só ficha deste estabelecimento
    const { data: ficha, error: erroDaFicha } = await supabase
      .from("professionals")
      .select("photo_url")
      .eq("id", data.professionalId)
      .eq("shop_id", data.shopId)
      .maybeSingle();
    if (erroDaFicha || !ficha) throw new Error(NAO_SALVOU);

    let novo: string | null = null;
    if (data.webpBase64 !== null) {
      // o envio passa por cima da trava de plano do balde; tirar a foto segue livre
      const { exigirPlanoEmDia } = await import("@/lib/loja/plano-em-dia.server");
      await exigirPlanoEmDia(data.shopId);
      const bytes = bytesDoBase64(data.webpBase64);
      const validacao = bytes && validarWebpDaFoto(bytes);
      if (!bytes || !validacao || !validacao.ok) {
        logger.warn("[foto-do-profissional] envio recusado", {
          motivo: validacao && !validacao.ok ? validacao.motivo : "base64",
        });
        throw new Error("Não aceitamos esta imagem. Escolha uma foto JPEG, PNG ou WebP.");
      }
      novo = caminhoDaFoto(data.professionalId, novoNomeDaFoto());
      const { error } = await supabaseAdmin.storage
        .from(BUCKET)
        .upload(novo, bytes, { contentType: "image/webp", upsert: false, cacheControl: "3600" });
      if (error) {
        logger.error("[foto-do-profissional] falha ao gravar", { erro: resumoDoErro(error) });
        throw new Error(NAO_SALVOU);
      }
    }

    // pela sessão de quem envia: plano vencido e papel são conferidos pelo banco
    const { data: gravadas, error } = await supabase
      .from("professionals")
      .update({ photo_url: novo })
      .eq("id", data.professionalId)
      .eq("shop_id", data.shopId)
      .select("id");
    if (error || !gravadas?.length) {
      logger.warn("[foto-do-profissional] a ficha não foi gravada", { codigo: error?.code });
      if (novo) await apagarCaminhos(BUCKET, [novo]);
      throw new Error(NAO_SALVOU);
    }
    // photo_url é gravável pela sessão: só sai arquivo da pasta desta ficha
    const antigo = ficha.photo_url;
    if (antigo && CAMINHO_OPACO.test(antigo) && antigo.startsWith(`${data.professionalId}/`))
      await apagarCaminhos(BUCKET, [antigo]);
    return { ok: true };
  });
