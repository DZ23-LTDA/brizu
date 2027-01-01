/**
 * Quest §25 — Scheduler do blog NO CORE (não cron do host).
 *
 * POST /api/public/hooks/blog-cron
 * Chamado pela rotina brizu-blog (pg_cron + pg_net, migração 20261124002850)
 * com o cabeçalho x-cron-secret = CRON_SECRET, o mesmo das outras rotinas.
 * - Publica posts agendados vencidos (idempotente).
 * - Se BLOG_GENERATION_ENABLED=true, dispara a geração diária por brand
 *   (locks internos garantem máx 1/dia por brand).
 */
import { BLOG_BRANDS } from "@/lib/contracts/blog.contract";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

// ok: true não basta aqui: falha por dentro não conta como terminou bem
const ROTINA = {
  nome: "brizu-blog",
  falhou: (c: Record<string, unknown>) => /"status":"FAILED"/.test(JSON.stringify(c)),
  falhas: (c: Record<string, unknown>) => Number((c.data as { falhas?: number }).falhas),
};

export const Route = createFileRoute("/api/public/hooks/blog-cron")({
  server: {
    handlers: {
      POST: vigiada(ROTINA, async ({ request }) => {
        const rl = await checkRateLimit("blog-cron:global", 30, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const segredo = conferirSegredoDoPedido(
          request,
          "x-cron-secret",
          lerAmbiente("CRON_SECRET"),
          { aparar: true },
        );
        if (segredo === "sem_segredo") {
          return new Response("Cron secret not configured", { status: 503 });
        }
        if (segredo !== "ok") {
          return new Response("Unauthorized", { status: 401 });
        }

        const blog = await import("@/lib/conteudo/blog.server");

        // 1) Publicar agendados vencidos.
        let falhas = 0;
        const published = await blog.publishScheduledPosts(() => falhas++);

        // 2) Geração diária (habilitada por env; locks = máx 1/dia/brand).
        const generation: Array<Record<string, unknown>> = [];
        if ((lerAmbiente("BLOG_GENERATION_ENABLED") ?? "false") === "true") {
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

        return Response.json({ ok: true, data: { published, generation, falhas } });
      }),
    },
  },
});
