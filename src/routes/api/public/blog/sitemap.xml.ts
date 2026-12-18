/**
 * Quest §24 — SEO: sitemap.xml dinâmico dos posts publicados.
 * GET /api/public/blog/sitemap.xml (sem auth, rate-limited).
 */
import { PUBLIC_BLOG_BRAND } from "@/lib/contracts/blog.contract";
import { createFileRoute } from "@tanstack/react-router";
import { checkRateLimit, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { MARCA } from "@/lib/infra/marca";

// Schema pós-215 (migration 216) ainda não está nos tipos gerados do Supabase.

// SEO (canonical, sitemap, RSS): sempre o domínio canônico fixo
const SITE_BASE = MARCA.origem;

export const Route = createFileRoute("/api/public/blog/sitemap/xml")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        // import aqui dentro (G6 item 9, O1): no topo, o cliente do Supabase ia
        // para o bundle principal do navegador de toda página
        const { supabase } = await import("@/integrations/supabase/client");
        const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "anon";
        const rl = await checkRateLimit(`blog-sitemap:${ip}`, 60, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const { data: posts } = await supabase
          .from("blog_public_posts" as never)
          .select("slug, published_at, updated_at")
          .eq("brand", PUBLIC_BLOG_BRAND)
          .order("published_at", { ascending: false })
          .limit(500);

        const urls = (posts ?? [])
          .map((p: { slug: string; published_at: string | null; updated_at: string | null }) => {
            const lastmod = (p.updated_at ?? p.published_at ?? "").slice(0, 10);
            return [
              "  <url>",
              `    <loc>${SITE_BASE}/blog/${p.slug}</loc>`,
              lastmod ? `    <lastmod>${lastmod}</lastmod>` : "",
              "    <changefreq>weekly</changefreq>",
              "  </url>",
            ]
              .filter(Boolean)
              .join("\n");
          })
          .join("\n");

        const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
        return new Response(xml, {
          headers: {
            "content-type": "application/xml; charset=utf-8",
            "cache-control": "public, max-age=300, s-maxage=600",
          },
        });
      },
    },
  },
});
