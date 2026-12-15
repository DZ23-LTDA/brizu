/**
 * Contrato BLOG (§19):
 *   POST /api/admin/blog/:id/unpublish
 * Volta para draft preservando conteúdo. Idempotente.
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  assertPlatformAdmin,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/quest/auth-api.server";

export const Route = createFileRoute("/api/admin/blog/$id/unpublish")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertPlatformAdmin(ctx);

        const blog = await import("@/lib/conteudo/blog.server");
        return withIdempotency(ctx, request, `blog:unpublish:${params.id}`, async () => {
          try {
            const post = await blog.unpublishPost(params.id);
            return { status: 200, body: { ok: true, data: post } };
          } catch (e) {
            if ((e as Error).message === "POST_NOT_FOUND") {
              return {
                status: 404,
                body: { ok: false, error: { code: "NOT_FOUND", message: "post_not_found" } },
              };
            }
            throw e;
          }
        });
      }),
    },
  },
});
