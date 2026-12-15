/**
 * Contrato BLOG (§20):
 *   GET /api/admin/blog/generation/status
 * Estado da automação diária (schedule informativo; geração é do backend).
 */
import { createFileRoute } from "@tanstack/react-router";
import {
  apiOk,
  assertPlatformAdmin,
  requireApiAuth,
  withApiError,
} from "@/lib/quest/auth-api.server";

export const Route = createFileRoute("/api/admin/blog/generation/status")({
  server: {
    handlers: {
      GET: withApiError(async ({ request }) => {
        const ctx = await requireApiAuth(request);
        await assertPlatformAdmin(ctx);

        const blog = await import("@/lib/conteudo/blog.server");
        return apiOk(await blog.getGenerationStatus());
      }),
    },
  },
});
