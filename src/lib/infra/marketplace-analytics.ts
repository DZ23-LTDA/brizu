export type MarketplaceEvent =
  | "shop_view"
  | "whatsapp_click"
  | "book_click"
  | "search"
  | "booking_started"
  | "service_selected"
  | "professional_selected"
  | "date_selected"
  | "time_selected"
  | "booking_login_required"
  | "booking_login_completed"
  | "booking_completed"
  | "city_view"
  | "share_click"
  | "favorite_click";

export interface TrackParams {
  event: MarketplaceEvent;
  shopId?: string | null;
  city?: string | null;
  state?: string | null;
  serviceId?: string | null;
  professionalId?: string | null;
  source?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Registra um evento do marketplace. Falhas são silenciosas (best-effort).
 */
export async function trackMarketplaceEvent(params: TrackParams): Promise<void> {
  // Successful bookings are recorded by the booking handler, after the RPC.
  if (params.event === "booking_completed") return;
  try {
    await fetch("/api/public/marketplace-event", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event: params.event, shopId: params.shopId }),
    });
  } catch {
    // best-effort, ignora falhas
  }
}
