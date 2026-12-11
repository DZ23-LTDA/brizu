import { z } from "zod";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { supabase } from "@/integrations/supabase/client";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit.server";

const PublicEvent = z.object({
  event: z.enum([
    "shop_view",
    "whatsapp_click",
    "book_click",
    "search",
    "booking_started",
    "service_selected",
    "professional_selected",
    "date_selected",
    "time_selected",
    "booking_login_required",
    "booking_login_completed",
    "city_view",
    "share_click",
    "favorite_click",
  ]),
  shopId: z.string().uuid().nullish(),
});

function configured() {
  return Boolean(
    lerAmbiente("SUPABASE_URL") &&
    (lerAmbiente("SUPABASE_SERVICE_ROLE_KEY") || lerAmbiente("SB_SERVICE_ROLE_KEY")),
  );
}

/** Public telemetry accepts only event names and public Barber shop IDs.
 * Arbitrary metadata, contact data and user-agent are never persisted.
 */
export async function recordMarketplaceEvent(request: Request): Promise<void> {
  if (!configured()) return;
  try {
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin) return;
    if (Number(request.headers.get("content-length") ?? 0) > 1024) return;
    const text = await request.text();
    if (text.length > 1024) return;
    const parsed = PublicEvent.safeParse(JSON.parse(text));
    if (!parsed.success) return;
    const { event, shopId } = parsed.data;
    const rate = await checkRateLimit(`marketplace-event:${getClientIp(request)}`, 60, 3600);
    if (!rate.allowed) return;
    if (shopId) {
      const { data, error } = await supabase
        .from("barber_catalog_profiles_scoped")
        .select("shop_id")
        .eq("shop_id", shopId)
        .maybeSingle();
      if (error || !data) return;
    } else if (event !== "search" && event !== "city_view") return;
    await supabaseAdmin.from("marketplace_analytics").insert({
      event_type: event,
      shop_id: shopId ?? null,
      source: "marketplace",
      metadata: {},
    });
  } catch {
    // Telemetry cannot break the public journey or disclose backend errors.
  }
}

/** Only the successful server booking path may emit a completed booking.
 * A persistent atomic limiter deduplicates RPC replays and concurrent calls.
 */
export async function recordCompletedBooking(appointmentId: string, shopId: string): Promise<void> {
  if (!configured()) return;
  try {
    const rate = await checkRateLimit(`marketplace-booking:${appointmentId}`, 1, 86400);
    if (!rate.allowed) return;
    await supabaseAdmin.from("marketplace_analytics").insert({
      event_type: "booking_completed",
      shop_id: shopId,
      source: "booking_wizard",
      metadata: {},
    });
  } catch {
    // The committed appointment remains authoritative if analytics is unavailable.
  }
}
