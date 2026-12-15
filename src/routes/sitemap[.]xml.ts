import { PUBLIC_BLOG_BRAND } from "@/lib/contracts/blog.contract";
import { createFileRoute } from "@tanstack/react-router";
import {
  type AvisoDoSitemap,
  cortarNoLimiteDeUrls,
  FalhaAoMontarSitemap,
  lerPostsDoBlog,
  MAXIMO_DE_POSTS,
  renderSitemapXml,
  type SitemapEntry,
} from "@/lib/marketplace/sitemap";
import { siteOrigin } from "@/lib/conteudo/seo";

/** Posts publicados do blog. Específico deste produto, não do núcleo. */
async function blogEntries(): Promise<{ entradas: SitemapEntry[]; avisos: AvisoDoSitemap[] }> {
  const { supabase } = await import("@/integrations/supabase/client");
  const { data, error } = await supabase
    .from("blog_public_posts" as never)
    .select("slug, published_at, updated_at")
    .eq("brand", PUBLIC_BLOG_BRAND)
    // só post com página: o teto conta só esses (rascunho sem slug não esconde o corte)
    .not("slug", "is", null)
    .neq("slug", "")
    .order("published_at", { ascending: false })
    // um a mais que o teto: lerPostsDoBlog sabe se passou (corta e avisa)
    .limit(MAXIMO_DE_POSTS + 1);

  // só a falha do banco vira 503 (como as lojas); post fora do contrato fica
  // de fora e vira aviso
  // resposta nula sem erro também é falha de leitura (nada de 200 sem os posts)
  if (error || data == null) throw new FalhaAoMontarSitemap("os posts do blog");
  return lerPostsDoBlog(data);
}

const STATIC_ENTRIES: SitemapEntry[] = [
  { path: "/", changefreq: "weekly", priority: "1.0" },
  { path: "/funcionalidades", changefreq: "monthly", priority: "0.8" },
  { path: "/planos", changefreq: "weekly", priority: "0.9" },
  { path: "/blog", changefreq: "daily", priority: "0.8" },
  { path: "/sou-cliente", changefreq: "daily", priority: "0.8" },
  { path: "/sobre", changefreq: "monthly", priority: "0.6" },
  { path: "/faq", changefreq: "monthly", priority: "0.7" },
  { path: "/contato", changefreq: "monthly", priority: "0.6" },
  { path: "/ajuda", changefreq: "weekly", priority: "0.5" },
  { path: "/termos", changefreq: "yearly", priority: "0.3" },
  { path: "/politica", changefreq: "yearly", priority: "0.3" },
  { path: "/lgpd", changefreq: "yearly", priority: "0.3" },
  // Rotas autenticadas, login, checkout, previews e APIs nunca entram aqui.
];

export const Route = createFileRoute("/sitemap.xml")({
  server: {
    handlers: {
      GET: async () => {
        /*
         * As entradas dinâmicas vêm do núcleo compartilhado. A implementação
         * anterior vivia neste arquivo e consultava `shops.visibility`, coluna
         * que não existe: a consulta falhava em silêncio e o sitemap saía sem
         * um único perfil de loja ou página de cidade.
         */
        /*
         * Falha REAL de banco (lojas, cidades ou posts que não puderam ser
         * lidos) NÃO vira sitemap sem elas (TEC-16): o buscador leria a
         * ausência como "páginas removidas" e o cache guardaria a lista pela
         * metade por uma hora. Responde 503, que diz "volte depois", sem cache.
         */
        let loja: Awaited<
          ReturnType<
            (typeof import("@/lib/marketplace/sitemap.server"))["marketplaceSitemapEntries"]
          >
        >;
        let blog: Awaited<ReturnType<typeof blogEntries>>;
        try {
          // só o servidor carrega a leitura (ela usa a chave de serviço)
          const { marketplaceSitemapEntries } = await import("@/lib/marketplace/sitemap.server");
          [loja, blog] = await Promise.all([marketplaceSitemapEntries(), blogEntries()]);
        } catch (erro) {
          console.error("[sitemap] lojas, cidades ou posts não carregaram", {
            erro: erro instanceof Error ? erro.message : String(erro),
          });
          return new Response("Sitemap temporariamente indisponível.", {
            status: 503,
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "no-store",
              "Retry-After": "300",
            },
          });
        }
        /*
         * Dado ruim ou acima de um teto NÃO derruba o arquivo (decisão do
         * orquestrador, 2026-12-10): 503 repetido faz o buscador perder a
         * indexação inteira. Serve o que cabe e é válido, e cada corte vai para
         * um log de erro estruturado (parte, motivo, quantos) para o painel da
         * plataforma. Acima do máximo do protocolo o arquivo é cortado (o
         * índice de sitemaps, que publicaria todos, é pendência).
         */
        const cortado = cortarNoLimiteDeUrls([
          ...STATIC_ENTRIES,
          ...loja.entradas,
          ...blog.entradas,
        ]);
        const avisos = [...loja.avisos, ...blog.avisos, ...cortado.avisos];
        if (avisos.length > 0) {
          console.error("[sitemap] degradado: itens fora do arquivo", {
            avisos,
            publicadas: cortado.entradas.length,
          });
        }
        const xml = renderSitemapXml(siteOrigin(), cortado.entradas);

        return new Response(xml, {
          headers: {
            "Content-Type": "application/xml",
            // degradado: cache curto, para o arquivo completo voltar logo
            "Cache-Control": avisos.length > 0 ? "public, max-age=300" : "public, max-age=3600",
          },
        });
      },
    },
  },
});
