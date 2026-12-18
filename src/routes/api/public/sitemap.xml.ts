import { PUBLIC_BLOG_BRAND } from "@/lib/contracts/blog.contract";
import { createFileRoute } from "@tanstack/react-router";
import { getPublicAppUrl } from "@/lib/infra/public-url";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";

const STATIC_ROUTES = [
  "",
  "/blog",
  "/planos",
  "/sou-cliente",
  "/faq",
  "/ajuda",
  "/contato",
  "/sobre",
  "/termos",
  "/politica",
  "/lgpd",
  "/funcionalidades",
];

export const Route = createFileRoute("/api/public/sitemap/xml")({
  server: {
    handlers: {
      GET: async () => {
        // import aqui dentro (G6 item 9, O1): no topo, o cliente do Supabase ia
        // para o bundle principal do navegador de toda página
        const { supabase } = await import("@/integrations/supabase/client");
        const baseUrl = getPublicAppUrl();

        // Fetch dynamic content
        const [posts, shops] = await Promise.all([
          supabase
            .from("blog_public_posts")
            .select("slug, updated_at")
            .eq("brand", PUBLIC_BLOG_BRAND),
          // A view escopada por vertical (barber_marketplace_shops) ainda não está nos
          // tipos gerados; filtrar por business_type dá o mesmo resultado e é tipado.
          supabase
            .from("marketplace_shops")
            .select("slug, updated_at")
            .in("business_type", [...CURRENT_VERTICAL.businessTypes]),
        ]);

        const urls = [
          ...STATIC_ROUTES.map(
            (route) => `
            <url>
              <loc>${baseUrl}${route}</loc>
              <changefreq>weekly</changefreq>
              <priority>${route === "" ? "1.0" : "0.8"}</priority>
            </url>
          `,
          ),
          ...((posts.data ?? []) as Array<{ slug: string; updated_at: string }>).map(
            (post) => `
            <url>
              <loc>${baseUrl}/blog/${post.slug}</loc>
              <lastmod>${new Date(post.updated_at).toISOString()}</lastmod>
              <changefreq>monthly</changefreq>
              <priority>0.6</priority>
            </url>
          `,
          ),
          ...(shops.data ?? []).map(
            (shop) => `
            <url>
              <loc>${baseUrl}/${shop.slug}</loc>
              <lastmod>${new Date(shop.updated_at ?? Date.now()).toISOString()}</lastmod>
              <changefreq>weekly</changefreq>
              <priority>0.7</priority>
            </url>
          `,
          ),
        ];

        const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  ${urls.join("")}
</urlset>`;

        return new Response(sitemap, {
          headers: {
            "Content-Type": "application/xml",
            "Cache-Control": "public, max-age=3600, s-maxage=86400",
          },
        });
      },
    },
  },
});
