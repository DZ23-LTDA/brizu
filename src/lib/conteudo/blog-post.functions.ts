/**
 * Criar, editar e publicar artigo pela tela. A sessão não grava em blog_posts (20261124003586): o servidor confere as
 * imagens e grava. Publicar passa sempre por dz23_publish_blog_post, a única porta que o banco aceita.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { IMAGEM_DE_FORA, temImagemDeForaNova } from "@/lib/conteudo/imagens-do-post";
import { publicarNoBanco } from "@/lib/conteudo/publicar-post.server";
import { minutosDeLeitura, oQueFaltaNoPublicado } from "@/lib/conteudo/texto-do-post";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { logger } from "@/lib/infra/logger";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";

const NAO_SALVOU = "Não conseguimos salvar o artigo agora. Tente de novo.";

const artigo = z.object({
  id: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(200),
  slug: z.string().trim().min(1).max(200),
  excerpt: z.string().max(400).nullable(),
  content_md: z.string().max(200_000),
  cover_url: z.string().max(2000).nullable(),
  og_image_url: z.string().max(2000).nullable(),
  category_id: z.string().uuid().nullable(),
  author_name: z.string().max(200).nullable(),
  status: z.enum(["draft", "published", "scheduled", "failed", "archived"]),
  seo_title: z.string().max(200).nullable(),
  seo_description: z.string().max(400).nullable(),
});

function falhou(onde: string, erro: { code?: string; message: string }): never {
  if (erro.code === "23505") throw new Error("Já existe um artigo com esse endereço.");
  // artigo publicado ou agendado não pode ficar incompleto: o gatilho do banco recusa e diz o que falta
  const falta = /blog_quality_gate_failed:(\S+)/.exec(erro.message)?.[1];
  if (falta) throw new Error(oQueFaltaNoPublicado(falta.split(",")));
  logger.error(`[blog] ${onde}`, { erro: resumoDoErro(erro) });
  throw new Error(NAO_SALVOU);
}

async function lerGravado(id: string) {
  const { data, error } = await supabaseAdmin
    .from("blog_posts")
    .select("status, cover_url, og_image_url, content_md")
    .eq("id", id)
    .maybeSingle();
  if (error) falhou("leitura antes de gravar", error);
  if (!data) throw new Error("Este artigo não existe mais. Recarregue a página.");
  return data;
}

/** `falhas`: o que falta para publicar. O texto fica salvo, fora do ar. */
export const salvarPostDoBlog = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => artigo.parse(d))
  .handler(async ({ data, context }): Promise<{ id: string; falhas: string[] }> => {
    await assertSuperAdmin(context);
    const { id, status, ...campos } = data;
    const gravado = id ? await lerGravado(id) : null;
    if (temImagemDeForaNova(campos, gravado)) throw new Error(IMAGEM_DE_FORA);

    const linha = {
      ...campos,
      author_id: context.userId,
      reading_minutes: minutosDeLeitura(campos.content_md),
    };
    // publicar vai pela função do banco, depois de gravar; o que não muda de situação não toca no relógio
    const publicar = status === "published" && gravado?.status !== "published";
    const situacao =
      publicar || status === gravado?.status
        ? {}
        : { status, published_at: null, scheduled_for: null, failure_reason: null };

    const gravacao = id
      ? supabaseAdmin
          .from("blog_posts")
          .update({ ...linha, ...situacao })
          .eq("id", id)
      : supabaseAdmin.from("blog_posts").insert({ ...linha, status: publicar ? "draft" : status });
    const { data: salvo, error } = await gravacao.select("id").single();
    if (error) falhou("gravação", error);

    return { id: salvo.id, falhas: publicar ? await publicarNoBanco(salvo.id) : [] };
  });

export const mudarPublicacaoDoPost = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ id: z.string().uuid(), publicar: z.boolean() }).parse(d))
  .handler(async ({ data, context }): Promise<{ falhas: string[] }> => {
    await assertSuperAdmin(context);
    if (data.publicar) return { falhas: await publicarNoBanco(data.id) };
    const { error } = await supabaseAdmin
      .from("blog_posts")
      .update({ status: "draft", published_at: null, scheduled_for: null })
      .eq("id", data.id);
    if (error) falhou("despublicação", error);
    return { falhas: [] };
  });
