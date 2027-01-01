/**
 * Quem ainda usa um arquivo de foto? Uma lista só, para remover da galeria e para a limpeza das fotos antigas
 * (scripts/cutover/limpar-fotos-antigas.mjs, que o Node lê direto: sem atalho `@/` e só sintaxe que some).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** Toda coluna que guarda foto, mesmo as que hoje não apontam para shop-assets: apagar não tem volta. */
export const ONDE_HA_FOTO: Record<string, readonly string[]> = {
  shops: ["logo_url", "cover_url"],
  shop_photos: ["storage_path", "url"],
  shop_news: ["image_url", "body"],
  shop_portfolio: ["before_path", "after_path", "before_url", "after_url"],
  before_after_photos: ["storage_path"],
  client_photos: ["storage_path"],
  professionals: ["photo_url"],
  profiles: ["avatar_url"],
  blog_posts: ["cover_url", "og_image_url", "content_md"],
};

/** Em qualquer estabelecimento. Pede a chave de serviço. Falha de leitura é erro, nunca "ninguém usa". */
export async function fotoEmUso(banco: SupabaseClient, caminho: string): Promise<boolean> {
  // o caminho pode estar no meio de um endereço inteiro, codificado ou não
  const trechos = new Set([caminho, encodeURI(caminho), encodeURIComponent(caminho)]);
  const consultas = await Promise.all(
    Object.entries(ONDE_HA_FOTO).flatMap(([tabela, colunas]) =>
      colunas.flatMap((coluna) =>
        [...trechos].map((t) =>
          banco
            .from(tabela)
            .select(coluna)
            .like(coluna, `%${t.replace(/[\\%_]/g, "\\$&")}%`)
            .limit(1),
        ),
      ),
    ),
  );
  for (const { error } of consultas)
    if (error) throw new Error(`uso de ${caminho}: ${error.message}`);
  return consultas.some(({ data }) => !!data?.length);
}
