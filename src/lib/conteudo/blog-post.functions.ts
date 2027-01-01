/**
 * Criar, editar e publicar artigo pela tela. A sessão não grava em blog_posts (20261124003586): o servidor confere as
 * imagens e grava. Publicar passa sempre por dz23_publish_blog_post, a única porta que o banco aceita.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { aindaDaParaAgendar, instanteDoDia } from "@/lib/conteudo/agendamento-do-post";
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
  agendar_para: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  seo_title: z.string().max(200).nullable(),
  seo_description: z.string().max(400).nullable(),
});

function falhou(onde: string, erro: { code?: string; message: string }): never {
  if (erro.code === "23505") throw new Error("Já existe um artigo com esse endereço.");
  // artigo publicado ou agendado não pode ficar incompleto: o gatilho do banco recusa e diz o que falta
  const falta = /blog_quality_gate_failed:(\S+)/.exec(erro.message)?.[1];
  if (falta) throw new Error(oQueFaltaNoPublicado(falta.split(",")));
  if (erro.message.includes("invalid_scheduled_blog_state")) {
    throw new Error("O dia agendado já passou. Escolha um novo dia ou publique agora.");
  }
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
    const { id, status, agendar_para, ...campos } = data;
    const gravado = id ? await lerGravado(id) : null;
    if (temImagemDeForaNova(campos, gravado)) throw new Error(IMAGEM_DE_FORA);
    const agendar = status === "scheduled" && agendar_para ? agendar_para : null;
    if (status === "scheduled" && !agendar && gravado?.status !== "scheduled") {
      throw new Error("Escolha o dia em que o artigo sai.");
    }
    if (agendar && gravado?.status === "published") {
      throw new Error("O artigo já está no ar: despublique antes de agendar.");
    }
    if (agendar && !aindaDaParaAgendar(agendar)) {
      throw new Error("Escolha um dia em que as 8h (horário de Brasília) ainda não passaram.");
    }

    const linha = {
      ...campos,
      author_id: context.userId,
      reading_minutes: minutosDeLeitura(campos.content_md),
    };
    // publicar e agendar vão pela função do banco, depois de gravar como rascunho (o banco não aceita editar um
    // agendado cujo dia passou); o que não muda de situação não toca no relógio
    const publicar = status === "published" && gravado?.status !== "published";
    const pelaFuncao = publicar || agendar !== null;
    const paraRascunho = {
      status: "draft",
      published_at: null,
      scheduled_for: null,
      failure_reason: null,
    };
    const situacao = pelaFuncao
      ? paraRascunho
      : status === gravado?.status
        ? {}
        : { ...paraRascunho, status };
    const gravacao = id
      ? supabaseAdmin
          .from("blog_posts")
          .update({ ...linha, ...situacao })
          .eq("id", id)
      : supabaseAdmin
          .from("blog_posts")
          .insert({ ...linha, status: pelaFuncao ? "draft" : status });
    const { data: salvo, error } = await gravacao.select("id").single();
    if (error) falhou("gravação", error);

    if (!pelaFuncao) return { id: salvo.id, falhas: [] };
    const quando = agendar ? new Date(instanteDoDia(agendar)!).toISOString() : undefined;
    return { id: salvo.id, falhas: await publicarNoBanco(salvo.id, quando) };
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
