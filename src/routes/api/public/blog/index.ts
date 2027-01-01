/**
 * Contrato BLOG (§18):
 *   GET /api/public/blog?category&brand&vertical&page
 * Somente publicados; origem (AI_GENERATED) nunca é exposta ao visitante.
 */
import { PUBLIC_BLOG_BRAND } from "@/lib/contracts/blog.contract";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";

export const Route = createFileRoute("/api/public/blog/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const ip = getClientIp(request);
        const rl = await checkRateLimit(`blog-public:${ip}`, 120, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const url = new URL(request.url);
        const parsed = z
          .object({
            category: z.string().max(80).optional(),
            vertical: z.enum(["BARBERSHOP", "GENERAL"]).optional(),
            page: z.coerce.number().int().min(1).max(500).optional(),
          })
          .safeParse(Object.fromEntries(url.searchParams));
        if (!parsed.success) {
          return Response.json({ ok: false, error: { code: "INVALID_REQUEST" } }, { status: 400 });
        }

        const blog = await import("@/lib/conteudo/blog.server");
        // A marca é do PRODUTO, nunca do cliente: este host serve apenas DZ23 Barber.
        // Antes, ?brand=DZ23_BEAUTY fazia o host do Barber devolver posts do Beleza.
        const result = await blog.listPublicPosts({ ...parsed.data, brand: PUBLIC_BLOG_BRAND });
        return Response.json({ ok: true, data: result });
      },
    },
  },
});
