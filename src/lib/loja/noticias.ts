/**
 * Notícias e promoções do estabelecimento (shop_news) para quem é cliente: a página pública e o aplicativo.
 * Os filtros de ativa e de validade vão na consulta: a RLS também deixa a equipe ler rascunho e vencida, e ela
 * abre as mesmas telas com a própria conta.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

/** Por estabelecimento: o que um publica muito não tira os outros da tela do cliente. */
const MAXIMO_DE_NOTICIAS = 6;

export type Noticia = {
  id: string;
  shopId: string;
  titulo: string;
  texto: string | null;
  imagem: string | null;
};

/** Da mais nova para a mais antiga; sem data de publicação é "publicada na hora" e vem na frente. */
export async function lerNoticias(
  supabase: SupabaseClient<Database>,
  loja: string,
): Promise<Noticia[]> {
  const agora = new Date().toISOString();
  const { data, error } = await supabase
    .from("shop_news")
    .select("id, shop_id, title, body, image_url")
    .eq("shop_id", loja)
    .eq("active", true)
    .or(`published_at.is.null,published_at.lte.${agora}`)
    .or(`expires_at.is.null,expires_at.gt.${agora}`)
    .order("published_at", { ascending: false, nullsFirst: true })
    .order("id", { ascending: true })
    .limit(MAXIMO_DE_NOTICIAS);
  if (error) throw new Error("shop_news_read_failed");
  return (data ?? []).map((n) => ({
    id: n.id,
    shopId: n.shop_id,
    titulo: n.title,
    texto: n.body,
    imagem: n.image_url,
  }));
}
