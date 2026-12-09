import { PUBLIC_BLOG_BRAND } from "@/lib/contracts/blog.contract";
import { createFileRoute } from "@tanstack/react-router";
import {
  marketplaceSitemapEntries,
  renderSitemapXml,
  type SitemapEntry,
} from "@/lib/marketplace/sitemap";
import { siteOrigin } from "@/lib/seo";

/** Posts publicados do blog. Específico deste produto, não do núcleo. */
async function blogEntries(): Promise<SitemapEntry[]> {
  const { supabase } = await import("@/integrations/supabase/client");
  const { data, error } = await supabase
    .from("blog_public_posts" as never)
    .select("slug, published_at, updated_at")
    .eq("brand", PUBLIC_BLOG_BRAND)
    .order("published_at", { ascending: false })
    .limit(500);

  if (error || !data) return [];
  return (data as Array<{ slug: string; published_at: string | null; updated_at: string | null }>)
    .filter((p) => !!p.slug)
    .map((p) => {
      const lastmod = (p.updated_at ?? p.published_at)?.slice(0, 10);
      return {
        path: `/blog/${p.slug}`,
        ...(lastmod ? { lastmod } : {}),
        changefreq: "monthly" as const,
        priority: "0.7",
      };
    });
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
         * Lojas e cidades que não puderam ser lidas NÃO viram sitemap sem elas
         * (TEC-16): o buscador leria a ausência como "páginas removidas" e o
         * cache guardaria a lista pela metade por uma hora. Responde 503, que
         * diz "volte depois", sem cache.
         */
        let shops: SitemapEntry[];
        try {
          shops = await marketplaceSitemapEntries();
        } catch (erro) {
          console.error("[sitemap] lojas e cidades não carregaram", {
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
        const posts = await blogEntries().catch(() => [] as SitemapEntry[]);
        const xml = renderSitemapXml(siteOrigin(), [...STATIC_ENTRIES, ...shops, ...posts]);

        return new Response(xml, {
          headers: {
            "Content-Type": "application/xml",
            "Cache-Control": "public, max-age=3600",
          },
        });
      },
    },
  },
});
