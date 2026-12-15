/**
 * Contrato BLOG (§19):
 *   GET /api/admin/blog — listagem administrativa (RBAC admin)
 * RBAC: blog é plataforma/multivertical — exige admin/super_admin.
 */
import { BLOG_BRANDS } from "@/lib/contracts/blog.contract";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  apiOk,
  assertPlatformAdmin,
  requireApiAuth,
  withApiError,
} from "@/lib/quest/auth-api.server";

export const Route = createFileRoute("/api/admin/blog/")({
  server: {
    handlers: {
      GET: withApiError(async ({ request }) => {
        const ctx = await requireApiAuth(request);
        await assertPlatformAdmin(ctx);

        const url = new URL(request.url);
        const parsed = z
          .object({
            status: z.enum(["published", "draft", "scheduled", "failed", "archived"]).optional(),
            brand: z.enum(BLOG_BRANDS).optional(),
            vertical: z.enum(["BARBERSHOP", "BEAUTY", "GENERAL"]).optional(),
          })
          .safeParse(Object.fromEntries(url.searchParams));

        const blog = await import("@/lib/conteudo/blog.server");
        return apiOk(await blog.listAdminPosts(parsed.success ? parsed.data : {}));
      }),
    },
  },
});
