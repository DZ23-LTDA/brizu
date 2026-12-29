/**
 * Contrato BLOG (§19):
 *   GET /api/admin/blog/:id      (detalhe + content_md)
 *   PATCH /api/admin/blog/:id    (edição parcial)
 *   DELETE /api/admin/blog/:id   (idempotente)
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  apiOk,
  assertPlatformAdmin,
  badRequest,
  notFound,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/conta/auth-api.server";
import { temImagemDeForaNova } from "@/lib/conteudo/imagens-do-post";

const patchSchema = z.object({
  title: z.string().min(5).max(200).optional(),
  slug: z
    .string()
    .regex(/^[a-z0-9-]{3,120}$/)
    .optional(),
  excerpt: z.string().max(400).optional(),
  content_md: z.string().min(50).optional(),
  cover_url: z.string().url().nullable().optional(),
  cover_alt: z.string().max(200).nullable().optional(),
  seo_title: z.string().max(120).nullable().optional(),
  seo_description: z.string().max(220).nullable().optional(),
  canonical_url: z.string().url().nullable().optional(),
  scheduled_for: z.string().datetime().nullable().optional(),
});

export const Route = createFileRoute("/api/admin/blog/$id")({
  server: {
    handlers: {
      GET: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertPlatformAdmin(ctx);

        const blog = await import("@/lib/conteudo/blog.server");
        const post = await blog.getAdminPost(params.id);
        if (!post) throw notFound("post_not_found");
        return apiOk(post);
      }),
      PATCH: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertPlatformAdmin(ctx);

        const body = await request.json().catch(() => null);
        const parsed = patchSchema.safeParse(body);
        if (!parsed.success) throw badRequest("invalid_patch");
        const blog = await import("@/lib/conteudo/blog.server");
        // o navegador do visitante recusa imagem de outro site; a que já estava gravada continua
        const { cover_url, content_md } = parsed.data;
        if (cover_url || content_md) {
          const gravado = await blog.getAdminPost(params.id);
          if (temImagemDeForaNova({ cover_url, content_md }, gravado)) {
            throw badRequest("image_must_be_uploaded_here");
          }
        }
        try {
          return apiOk(await blog.updateAdminPost(params.id, parsed.data));
        } catch (e) {
          if ((e as Error).message === "POST_NOT_FOUND") throw notFound("post_not_found");
          // artigo no ar não pode ficar incompleto: nada foi salvo
          if ((e as Error).message.includes("blog_quality_gate_failed")) {
            throw badRequest("post_failed_quality_gate");
          }
          throw e;
        }
      }),
      DELETE: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertPlatformAdmin(ctx);

        return withIdempotency(ctx, request, `blog:delete:${params.id}`, async () => {
          const blog = await import("@/lib/conteudo/blog.server");
          const result = await blog.deletePost(params.id);
          return { status: 200, body: { ok: true, data: result } };
        });
      }),
    },
  },
});
