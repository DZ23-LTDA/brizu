import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { imagemDaCasa } from "@/lib/media/imagem-da-casa";

/**
 * Publica (ou agenda) pela função do banco: o gatilho de blog_posts recusa a mudança feita direto na tabela. Devolve o
 * que falta para publicar; reprovado, o artigo fica salvo como "falhou".
 */
export async function publicarNoBanco(id: string, quando?: string): Promise<string[]> {
  // a função do banco só vê se há capa; a tela só mostra a nossa. As duas têm de concordar
  const { data: post, error: erroDaLeitura } = await supabaseAdmin
    .from("blog_posts")
    .select("cover_url")
    .eq("id", id)
    .maybeSingle();
  if (erroDaLeitura) throw new Error(`post_publish_failed:${erroDaLeitura.message}`);
  if (post?.cover_url && !imagemDaCasa(post.cover_url)) return ["BLOG_IMAGE_PROVIDER_REQUIRED"];

  const { data, error } = await supabaseAdmin.rpc("dz23_publish_blog_post", {
    _post_id: id,
    ...(quando ? { _publish_at: quando } : {}),
  });
  if (error) throw new Error(`post_publish_failed:${error.message}`);
  const resultado = data?.[0];
  if (!resultado) throw new Error("post_publish_failed:sem_resposta");
  return resultado.ok ? [] : resultado.failures;
}
