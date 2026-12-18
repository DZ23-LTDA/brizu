import { PUBLIC_BLOG_BRAND } from "@/lib/contracts/blog.contract";
import { createFileRoute } from "@tanstack/react-router";
import { listPublicPosts } from "@/lib/conteudo/blog.server";
import { MARCA } from "@/lib/infra/marca";

// SEO (canonical, sitemap, RSS): sempre o domínio canônico fixo
const ORIGIN = MARCA.origem;
const esc = (s: string) =>
  (s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export const Route = createFileRoute("/blog/rss.xml")({
  server: {
    handlers: {
      GET: async () => {
        const { items } = await listPublicPosts({
          brand: PUBLIC_BLOG_BRAND,
          vertical: "BARBERSHOP",
        }).catch(() => ({ items: [] as Array<Record<string, unknown>> }));
        const body = (
          items as Array<{
            slug: string;
            title: string;
            excerpt?: string | null;
            published_at?: string | null;
          }>
        )
          .map((p) => {
            const url = `${ORIGIN}/blog/${p.slug}`;
            const pub = p.published_at ? new Date(p.published_at).toUTCString() : "";
            return `    <item>
      <title>${esc(p.title)}</title>
      <link>${url}</link>
      <guid isPermaLink="true">${url}</guid>
      ${p.excerpt ? `<description>${esc(p.excerpt)}</description>` : ""}
      ${pub ? `<pubDate>${pub}</pubDate>` : ""}
    </item>`;
          })
          .join("\n");
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Brizu — Blog</title>
    <link>${ORIGIN}/blog</link>
    <description>Gestão, tendências e boas práticas para negócios de beleza e bem-estar e seus profissionais.</description>
    <language>pt-BR</language>
    <atom:link href="${ORIGIN}/blog/rss.xml" rel="self" type="application/rss+xml"/>
${body}
  </channel>
</rss>`;
        return new Response(xml, {
          headers: {
            "Content-Type": "application/rss+xml; charset=utf-8",
            "Cache-Control": "public, max-age=3600",
          },
        });
      },
    },
  },
});
