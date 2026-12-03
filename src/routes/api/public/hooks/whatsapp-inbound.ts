import { logger } from "@/lib/logger";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/rate-limit.server";

const WebhookPayloadSchema = z.object({
  from: z.string().min(8),
  to: z.string().min(8),
  contact_name: z.string().optional().nullable(),
  body: z.string().optional().nullable(),
  media_url: z.string().optional().nullable(),
  media_type: z.enum(["image", "audio", "video", "document", "sticker"]).optional().nullable(),
  external_id: z.string().min(1),
});

export const Route = createFileRoute("/api/public/hooks/whatsapp-inbound")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ip = getClientIp(request);
        const rl = await checkRateLimit(`wa-inbound:${ip}`, 120, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const apiKey =
          request.headers.get("x-api-key") ||
          request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ||
          "";

        const expected = process.env.DZ23_CONNECT_API_KEY;
        if (!expected) {
          logger.error("[whatsapp-inbound] DZ23_CONNECT_API_KEY not configured");
          return Response.json({ error: "server_misconfigured" }, { status: 500 });
        }

        const { timingSafeEqual } = await import("crypto");
        const a = Buffer.from(apiKey);
        const b = Buffer.from(expected);
        if (a.length !== b.length || !timingSafeEqual(a, b)) {
          return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }

        const rawPayload = await request.json();
        const result = WebhookPayloadSchema.safeParse(rawPayload);
        if (!result.success) {
          return Response.json(
            { error: "invalid_payload", details: result.error.format() },
            { status: 400 },
          );
        }

        const { processWhatsAppInbound } = await import("@/lib/whatsapp-inbound.server");
        const procResult = await processWhatsAppInbound(result.data);

        return Response.json(procResult, {
          status: procResult.ok ? 200 : procResult.error === "shop_not_found" ? 404 : 500,
        });
      },
    },
  },
});
