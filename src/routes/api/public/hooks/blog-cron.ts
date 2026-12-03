/**
 * Quest §25 — Scheduler do blog NO CORE (não cron do host).
 *
 * POST /api/public/hooks/blog-cron
 * Chamado por pg_cron + pg_net (migration 216) com Bearer BLOG_CRON_SECRET.
 * - Publica posts agendados vencidos (idempotente).
 * - Se BLOG_GENERATION_ENABLED=true, dispara a geração diária por brand
 *   (locks internos garantem máx 1/dia por brand).
 */
import { BLOG_BRANDS } from "@/lib/contracts/blog.contract";
import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/logger";
import { checkRateLimit, tooManyRequests } from "@/lib/rate-limit.server";
import { timingSafeEqualStr } from "@/lib/quest/secrets.server";

export const Route = createFileRoute("/api/public/hooks/blog-cron")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const rl = await checkRateLimit("blog-cron:global", 30, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const expected = process.env.BLOG_CRON_SECRET?.trim();
        if (!expected) return new Response("Cron secret not configured", { status: 503 });
        const auth = request.headers.get("authorization") ?? "";
        const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : auth.trim();
        if (!bearer || !timingSafeEqualStr(bearer, expected)) {
          return new Response("Unauthorized", { status: 401 });
        }

        const blog = await import("@/lib/quest/blog.server");

        // 1) Publicar agendados vencidos.
        const published = await blog.publishScheduledPosts();

        // 2) Geração diária (habilitada por env; locks = máx 1/dia/brand).
        const generation: Array<Record<string, unknown>> = [];
        if ((process.env.BLOG_GENERATION_ENABLED ?? "false") === "true") {
          for (const brand of BLOG_BRANDS) {
            try {
              const r = await blog.runBlogGeneration({ brand, trigger: "SCHEDULER" });
              generation.push({ brand, status: r.status, run_id: r.run_id || null });
            } catch (e) {
              logger.error("[blog-cron] generation error", e, { brand });
              generation.push({ brand, status: "FAILED", error: (e as Error).message });
            }
          }
        }

        return Response.json({ ok: true, data: { published, generation } });
      },
    },
  },
});
