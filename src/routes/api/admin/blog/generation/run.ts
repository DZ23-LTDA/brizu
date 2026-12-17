/**
 * Contrato BLOG (§20):
 *   POST /api/admin/blog/generation/run
 * Disparo MANUAL da automação (enfileira; nunca gera no frontend). Idempotente.
 * IA NUNCA é chamada do browser — todo o pipeline roda server-side (§26).
 */
import { BLOG_BRANDS } from "@/lib/contracts/blog.contract";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  assertPlatformAdmin,
  badRequest,
  requireApiAuth,
  withApiError,
  withIdempotency,
} from "@/lib/quest/auth-api.server";
import { checkRateLimit, tooManyRequests } from "@/lib/infra/rate-limit.server";

export const Route = createFileRoute("/api/admin/blog/generation/run")({
  server: {
    handlers: {
      POST: withApiError(async ({ request }) => {
        const ctx = await requireApiAuth(request);
        await assertPlatformAdmin(ctx);

        const rl = await checkRateLimit(`blog-gen-run:${ctx.userId}`, 5, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const body = await request
          .clone()
          .json()
          .catch(() => null);
        const parsed = z
          .object({
            brand: z.enum(BLOG_BRANDS).optional(),
            vertical: z.enum(["BARBERSHOP", "BEAUTY", "GENERAL"]).optional(),
          })
          .safeParse(body ?? {});
        if (!parsed.success) throw badRequest("invalid_generation_params");

        return withIdempotency(ctx, request, "blog:generation:run", async () => {
          const blog = await import("@/lib/conteudo/blog.server");
          const result = await blog.runBlogGeneration({
            ...parsed.data,
            trigger: "MANUAL",
          });
          if (result.status === "SKIPPED") {
            return {
              status: 200,
              body: {
                ok: true,
                data: { queued: false, run_id: result.run_id, skipped: result.reason },
              },
            };
          }
          return {
            status: 202,
            body: {
              ok: true,
              data: { queued: true, run_id: result.run_id, status: result.status },
            },
          };
        });
      }),
    },
  },
});
