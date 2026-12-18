/**
 * Quest §24 — SEO: feed RSS 2.0 dinâmico dos posts publicados.
 * GET /api/public/blog/rss.xml (sem auth, rate-limited).
 */
import { PUBLIC_BLOG_BRAND } from "@/lib/contracts/blog.contract";
import { createFileRoute } from "@tanstack/react-router";
import { checkRateLimit, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { MARCA } from "@/lib/infra/marca";

// Schema pós-215 (migration 216) ainda não está nos tipos gerados do Supabase.

// SEO (canonical, sitemap, RSS): sempre o domínio canônico fixo
const SITE_BASE = MARCA.origem;

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export const Route = createFileRoute("/api/public/blog/rss/xml")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        // import aqui dentro (G6 item 9, O1): no topo, o cliente do Supabase ia
        // para o bundle principal do navegador de toda página
        const { supabase } = await import("@/integrations/supabase/client");
        const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "anon";
        const rl = await checkRateLimit(`blog-rss:${ip}`, 60, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const { data: posts } = await supabase
          .from("blog_public_posts" as never)
          .select("title, slug, excerpt, published_at, updated_at")
          .eq("brand", PUBLIC_BLOG_BRAND)
          .order("published_at", { ascending: false })
          .limit(50);

        const items = (posts ?? [])
          .map(
            (p: {
              title: string;
              slug: string;
              excerpt: string | null;
              published_at: string | null;
              updated_at: string | null;
            }) => {
              const pubDate = p.published_at ? new Date(p.published_at).toUTCString() : "";
              return [
                "    <item>",
                `      <title>${xmlEscape(p.title ?? "")}</title>`,
                `      <link>${SITE_BASE}/blog/${p.slug}</link>`,
                `      <guid isPermaLink="true">${SITE_BASE}/blog/${p.slug}</guid>`,
                p.excerpt ? `      <description>${xmlEscape(p.excerpt)}</description>` : "",
                pubDate ? `      <pubDate>${pubDate}</pubDate>` : "",
                "    </item>",
              ]
                .filter(Boolean)
                .join("\n");
            },
          )
          .join("\n");

        const xml = [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
          "  <channel>",
          "    <title>Blog Brizu</title>",
          `    <link>${SITE_BASE}/blog</link>`,
          "    <description>Novidades, cuidados e tendências do universo Brizu.</description>",
          "    <language>pt-BR</language>",
          `    <atom:link href="${SITE_BASE}/api/public/blog/rss.xml" rel="self" type="application/rss+xml"/>`,
          items,
          "  </channel>",
          "</rss>",
          "",
        ].join("\n");

        return new Response(xml, {
          headers: {
            "content-type": "application/rss+xml; charset=utf-8",
            "cache-control": "public, max-age=300, s-maxage=600",
          },
        });
      },
    },
  },
});
