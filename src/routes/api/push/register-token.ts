/**
 * Push Device Token Registration
 *
 * Allows authenticated users to register their device tokens for push notifications.
 * Supports web, android, and ios platforms.
 */

import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
const Body = z.object({
  token: z.string().min(16).max(512),
  platform: z.enum(["web", "android", "ios"]),
  shop_id: z.string().uuid(),
});

export const Route = createFileRoute("/api/push/register-token")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const json = () => ({ "Content-Type": "application/json" });

        // Auth required
        const authHeader = request.headers.get("authorization");
        if (!authHeader?.startsWith("Bearer ")) {
          return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
            status: 401,
            headers: json(),
          });
        }

        let body: z.infer<typeof Body>;
        try {
          body = Body.parse(await request.json());
        } catch {
          return new Response(JSON.stringify({ ok: false, error: "VALIDATION_ERROR" }), {
            status: 400,
            headers: json(),
          });
        }

        // Get user from JWT in Authorization header
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const token = authHeader.replace("Bearer ", "");

        // Verify the JWT and get user
        const { data: userData, error: authError } = await supabaseAdmin.auth.getUser(token);
        if (authError || !userData.user) {
          return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
            status: 401,
            headers: json(),
          });
        }

        // A gravação vai por service_role (fura a RLS), então a autorização de
        // tenant que a policy device_tokens_insert_own faria — caller pertence à
        // loja — precisa ser refeita AQUI. Sem isto, um usuário logado registra o
        // próprio aparelho sob a loja de outro tenant e recebe o push dela.
        const { data: belongs, error: authzError } = await supabaseAdmin.rpc(
          "user_belongs_to_shop",
          { _shop_id: body.shop_id, _user_id: userData.user.id },
        );
        if (authzError || belongs !== true) {
          return new Response(JSON.stringify({ ok: false, error: "forbidden" }), {
            status: 403,
            headers: json(),
          });
        }

        const { registerDeviceToken } = await import("@/lib/realtime/push-orchestration.server");
        await registerDeviceToken({
          tenantId: body.shop_id,
          userId: userData.user.id,
          token: body.token,
          platform: body.platform,
        });

        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: json() });
      },
    },
  },
});
