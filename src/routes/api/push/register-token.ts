/**
 * Push Device Token Registration
 *
 * Token de push nativo do aparelho. O registro (POST) está desligado até o envio
 * nativo existir; a remoção (DELETE) desativa o token no logout.
 */

import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  recusaDoSegundoFator,
  recusaDoSuporte,
  sessaoDoBearer,
} from "@/lib/conta/sessao-do-bearer.server";
const CorpoRemocao = z.object({ token: z.string().min(16).max(512) });

export const Route = createFileRoute("/api/push/register-token")({
  server: {
    handlers: {
      /**
       * Gravação do token nativo: DESLIGADA no código (não por configuração) até
       * existir o envio FCM/APNs e a troca de dono do token como operação atômica
       * no banco (trava por token, um único dono ativo) com prova de posse além
       * do próprio token. Hoje nenhum token é gravado nem reatribuído.
       */
      POST: async () =>
        new Response(JSON.stringify({ ok: false, error: "push_nativo_desligado" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        }),
      /** Desativa o token deste aparelho nas linhas da própria pessoa (logout). */
      DELETE: async ({ request }) => {
        const json = () => ({ "Content-Type": "application/json" });
        const authHeader = request.headers.get("authorization");
        if (!authHeader?.startsWith("Bearer ")) {
          return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
            status: 401,
            headers: json(),
          });
        }
        let corpo: z.infer<typeof CorpoRemocao>;
        try {
          corpo = CorpoRemocao.parse(await request.json());
        } catch {
          return new Response(JSON.stringify({ ok: false, error: "VALIDATION_ERROR" }), {
            status: 400,
            headers: json(),
          });
        }
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { data: userData, error: authError } = await supabaseAdmin.auth.getUser(
          authHeader.replace("Bearer ", ""),
        );
        if (authError || !userData.user) {
          return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
            status: 401,
            headers: json(),
          });
        }
        const sessao = await sessaoDoBearer(authHeader.slice(7));
        if (sessao === "suporte") return recusaDoSuporte();
        if (sessao === "falta_fator") return recusaDoSegundoFator();
        if (sessao !== "livre") {
          return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
            status: sessao === "encerrada" ? 401 : 503,
            headers: json(),
          });
        }
        // teto por pessoa: o DELETE não vira ferramenta de desligar aparelhos em massa
        const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
        const limite = await checkRateLimit(`push-token-remover:${userData.user.id}`, 20, 60);
        if (!limite.allowed) {
          return new Response(JSON.stringify({ ok: false, error: "rate_limited" }), {
            status: 429,
            headers: json(),
          });
        }
        const { unregisterDeviceToken } = await import("@/lib/realtime/push-orchestration.server");
        const { logEvent } = await import("@/lib/realtime/observability.server");
        // sessão válida exigida; só as linhas da própria pessoa são desativadas
        const desativou = await unregisterDeviceToken(corpo.token, userData.user.id);
        logEvent("device_token_unregistered", { user_id: userData.user.id, ok: desativou });
        return new Response(JSON.stringify(desativou ? { ok: true } : { ok: false }), {
          status: desativou ? 200 : 500,
          headers: json(),
        });
      },
    },
  },
});
