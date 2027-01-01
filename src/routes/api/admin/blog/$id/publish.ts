/**
 * Contrato BLOG (§19):
 *   POST /api/admin/blog/:id/publish
 * Passa pelo quality gate (§22); falhou = post marcado FAILED. Idempotente.
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  assertPlatformAdmin,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/conta/auth-api.server";
import { horaQueARotinaCumpre } from "@/lib/conteudo/agendamento-do-post";

export const Route = createFileRoute("/api/admin/blog/$id/publish")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertPlatformAdmin(ctx);

        const body = await request
          .clone()
          .json()
          .catch(() => null);
        const parsed = z
          .object({ publish_at: z.string().datetime().optional() })
          .safeParse(body ?? {});
        if (!parsed.success) {
          return Response.json(
            { ok: false, error: { code: "BAD_REQUEST", message: "invalid_publish_at" } },
            { status: 400 },
          );
        }

        // agendar é por dia: quem publica é a rotina das 8h, e outra hora atrasaria o artigo até o dia seguinte
        const quando = parsed.data.publish_at;
        if (quando && !horaQueARotinaCumpre(quando)) {
          return Response.json(
            {
              ok: false,
              error: { code: "BAD_REQUEST", message: "publish_at_must_be_8h_brasilia" },
            },
            { status: 400 },
          );
        }

        return withIdempotency(ctx, request, `blog:publish:${params.id}`, async () => {
          const blog = await import("@/lib/conteudo/blog.server");
          try {
            const post = await blog.publishPost(params.id, parsed.data.publish_at);
            return { status: 200, body: { ok: true, data: post } };
          } catch (e) {
            const msg = (e as Error).message;
            if (msg === "POST_NOT_FOUND") {
              return {
                status: 404,
                body: { ok: false, error: { code: "NOT_FOUND", message: "post_not_found" } },
              };
            }
            if (msg === "QUALITY_GATE_FAILED") {
              return {
                status: 422,
                body: {
                  ok: false,
                  error: { code: "QUALITY_GATE_FAILED", message: "post_failed_quality_gate" },
                },
              };
            }
            throw e;
          }
        });
      }),
    },
  },
});
