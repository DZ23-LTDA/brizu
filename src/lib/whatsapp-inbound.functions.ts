import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

export const handleWhatsAppInbound = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        from: z.string(),
        to: z.string(),
        body: z.string().optional(),
        instance: z.string(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    // This is a bridge for the webhook to call internal logic if needed
    // Currently, the webhook in src/routes/api/public/hooks/whatsapp-inbound.ts handles it directly.
    return { ok: true };
  });
