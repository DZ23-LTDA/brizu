/**
 * Contrato BLOG (§18):
 *   GET /api/public/blog/:slug
 * Conteúdo + SEO (seo_title, meta_description, canonical, og) + relacionados.
 */
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/blog/$slug")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const { recordPublicBlogView } = await import("@/lib/conteudo/blog-views.server");
        await recordPublicBlogView(request, params.slug);
        // Analytics is best-effort: it never blocks reading an article and
        // reveals neither private article existence nor backend credentials.
        return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
      },
      GET: async ({ params }) => {
        const slug = params.slug.trim().toLowerCase();
        if (!/^[a-z0-9-]{1,120}$/.test(slug)) {
          return Response.json({ ok: false, error: { code: "INVALID_REQUEST" } }, { status: 400 });
        }
        const blog = await import("@/lib/conteudo/blog.server");
        const result = await blog.getPublicPost(slug);
        if (!result) {
          return Response.json(
            { ok: false, error: { code: "NOT_FOUND", message: "post_not_found" } },
            { status: 404 },
          );
        }
        return Response.json({ ok: true, data: result });
      },
    },
  },
});
