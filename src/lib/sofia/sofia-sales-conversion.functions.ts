// Sofia Sales Engine — Conversion Helper (PR-028).
//
// Single entry point for ALL booking surfaces (Sofia chat, WhatsApp Sofia,
// public booking, admin panel, internal scheduling) to notify the sales
// engine that a booking landed. The helper delegates to
// `attemptOpportunityConversion` (best-effort, conservative).
//
// Safety:
//   - Authenticated server function (requireSupabaseAuth).
//   - Never throws on caller; returns aggregated counts only.
//   - Never persists or returns PII.

import { z } from "zod";
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const inputSchema = z.object({
  shopId: z.string().regex(UUID_RE),
  customerId: z.string().regex(UUID_RE),
  threadId: z.string().min(1).max(128).optional().nullable(),
  bookingCreatedAtIso: z.string().datetime().optional(),
  windowMinutes: z.number().int().min(1).max(180).optional(),
  source: z.string().min(1).max(64).optional(),
});

export type NotifyBookingForConversionInput = z.infer<typeof inputSchema>;

export type NotifyBookingForConversionResult = {
  ok: boolean;
  converted: number;
  reason?: string;
};

export const notifyBookingForConversion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: NotifyBookingForConversionInput) => inputSchema.parse(d))
  .handler(async ({ data }): Promise<NotifyBookingForConversionResult> => {
    try {
      const { attemptOpportunityConversion } =
        await import("@/lib/sofia/sofia-sales-hint-persistence.server");
      const res = await attemptOpportunityConversion({
        shopId: data.shopId,
        customerId: data.customerId,
        threadId: data.threadId ?? null,
        bookingCreatedAt: data.bookingCreatedAtIso ? new Date(data.bookingCreatedAtIso) : undefined,
        windowMinutes: data.windowMinutes,
        source: data.source ?? "external_surface",
      });
      return { ok: true, converted: res.converted, reason: res.reason };
    } catch (err) {
      return { ok: false, converted: 0, reason: err instanceof Error ? err.name : "exception" };
    }
  });
