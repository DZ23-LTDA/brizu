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
  if (post?.cover_url && !imagemDaCasa(post.cover_url)) {
    // recusado como os outros: fica "falhou" com o motivo, e o agendado não é tentado para sempre
    const falha = "BLOG_IMAGE_PROVIDER_REQUIRED";
    const { error: erroDaMarca } = await supabaseAdmin
      .from("blog_posts")
      .update({
        status: "failed",
        published_at: null,
        scheduled_for: null,
        failure_reason: `quality_gate:${falha}`,
      })
      .eq("id", id)
      // só a capa que foi recusada: se alguém a trocou no meio, nada muda
      .eq("cover_url", post.cover_url)
      .neq("status", "published");
    if (erroDaMarca) throw new Error(`post_publish_failed:${erroDaMarca.message}`);
    return [falha];
  }

  const { data, error } = await supabaseAdmin.rpc("dz23_publish_blog_post", {
    _post_id: id,
    ...(quando ? { _publish_at: quando } : {}),
  });
  if (error) throw new Error(`post_publish_failed:${error.message}`);
  const resultado = data?.[0];
  if (!resultado) throw new Error("post_publish_failed:sem_resposta");
  return resultado.ok ? [] : resultado.failures;
}
