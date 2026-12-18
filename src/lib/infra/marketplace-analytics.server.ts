import { createHmac } from "node:crypto";
import { z } from "zod";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { supabase } from "@/integrations/supabase/client";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { checkRateLimit, getClientIp } from "@/lib/infra/rate-limit.server";
import { logger } from "@/lib/infra/logger";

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

/** Passos do agendamento: só entram na contagem agregada por loja e dia. */
const PASSOS = new Set([
  "booking_started",
  "service_selected",
  "professional_selected",
  "date_selected",
  "time_selected",
]);

/**
 * Chave do limite de abuso sem guardar o IP: embaralhado com um segredo do
 * servidor, e o registro do limite expira sozinho.
 */
function chaveDeQuemPede(request: Request): string {
  const segredo =
    lerAmbiente("SUPABASE_SERVICE_ROLE_KEY") || lerAmbiente("SB_SERVICE_ROLE_KEY") || "";
  return createHmac("sha256", segredo).update(getClientIp(request)).digest("hex").slice(0, 32);
}

/** Soma um na contagem do passo (loja e dia). Nenhum dado de quem passou. */
async function contarPasso(shopId: string, passo: string): Promise<void> {
  const { error } = await supabaseAdmin.rpc("brizu_contar_passo", {
    _shop_id: shopId,
    _passo: passo,
  });
  // sem isto o funil encolheria calado
  if (error) logger.warn("passo do agendamento não contado", { passo, erro: error.message });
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
    const rate = await checkRateLimit(`marketplace-event:${chaveDeQuemPede(request)}`, 60, 3600);
    if (!rate.allowed) return;
    if (shopId) {
      const { data, error } = await supabase
        .from("barber_catalog_profiles_scoped")
        .select("shop_id")
        .eq("shop_id", shopId)
        .maybeSingle();
      if (error || !data) return;
    } else if (event !== "search" && event !== "city_view") return;
    if (PASSOS.has(event)) {
      await contarPasso(shopId!, event);
      return;
    }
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
    await contarPasso(shopId, "booking_completed");
  } catch {
    // The committed appointment remains authoritative if analytics is unavailable.
  }
}
