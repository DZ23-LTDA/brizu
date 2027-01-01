import { createFileRoute } from "@tanstack/react-router";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { z } from "zod";
import { checkRateLimit, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { sofiaBarberReply } from "@/lib/sofia/sofia-barber.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";

const Body = z.object({
  shop_id: z.string().uuid(),
  conversation_id: z.string().uuid(),
});

function authorized(request: Request): boolean {
  return (
    conferirSegredoDoPedido(request, "authorization", lerAmbiente("SOFIA_INTERNAL_SECRET"), {
      aparar: true,
    }) === "ok"
  );
}

export const Route = createFileRoute("/api/internal/sofia/reply")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!authorized(request)) return new Response("Unauthorized", { status: 401 });

        const parsed = Body.safeParse(await request.json().catch(() => null));
        if (!parsed.success)
          return Response.json({ ok: false, error: "invalid_body" }, { status: 400 });

        const rl = await checkRateLimit(`sofia-core:${parsed.data.shop_id}`, 120, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const result = await sofiaBarberReply(parsed.data.shop_id, parsed.data.conversation_id);
        return Response.json(result);
      },
    },
  },
});
