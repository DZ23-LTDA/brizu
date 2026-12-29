/** Send Email Hook do Supabase Auth: POST /api/public/hooks/auth-email. As regras ficam em `@/lib/email/hook-do-auth.server`. */
import { createFileRoute } from "@tanstack/react-router";
import { tratarHookDeEmail } from "@/lib/email/hook-do-auth.server";

export const Route = createFileRoute("/api/public/hooks/auth-email")({
  server: {
    handlers: {
      POST: async ({ request }) => tratarHookDeEmail(request),
    },
  },
});
