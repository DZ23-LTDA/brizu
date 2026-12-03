import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { sendTextForShop } from "@/lib/evolution.server";

export type AppointmentDeliveryKind =
  | "review"
  | "confirmation"
  | "reminder_24h"
  | "reminder_2h"
  | "custom_reminder";
export type AppointmentDeliveryResult = "sent" | "skipped" | "replayed" | "recovery_required";
const scope = "barber_appointment_delivery_v1";
const noDispatchReasons = new Set([
  "shop_not_found",
  "no_instance",
  "not_connected",
  "provider_not_configured",
]);

/** Call only with appointment/shop IDs read by the authenticated server job.
 * A durable unique INSERT owns this delivery. Never expire or auto-reclaim an
 * uncertain POST: the provider has no proven idempotency contract here. */
export async function deliverAppointmentMessage(input: {
  appointmentId: string;
  shopId: string;
  kind: AppointmentDeliveryKind;
  /** Torna cada template configurável uma entrega independente e idempotente. */
  reminderId?: string;
  phone: string;
  text: string;
}): Promise<AppointmentDeliveryResult> {
  if (input.kind === "custom_reminder" && !input.reminderId) {
    throw new Error("custom_reminder_id_required");
  }
  const discriminator =
    input.kind === "custom_reminder" ? `${input.kind}:${input.reminderId}` : input.kind;
  const key = `barber-appointment-delivery:v1:${input.shopId}:${input.appointmentId}:${discriminator}`;
  const claim = await supabaseAdmin.from("idempotency_keys").insert({
    key,
    scope,
    expires_at: "infinity",
    response_status: 202,
    response_body: { state: "processing", kind: input.kind },
  });
  if (claim.error) {
    if (claim.error.code !== "23505") throw new Error("appointment_delivery_claim_failed");
    const existing = await supabaseAdmin
      .from("idempotency_keys")
      .select("scope,response_status,response_body")
      .eq("key", key)
      .maybeSingle();
    if (existing.error || !existing.data || existing.data.scope !== scope)
      throw new Error("appointment_delivery_claim_read_failed");
    const body = existing.data.response_body as { state?: string } | null;
    return existing.data.response_status === 200 && body?.state === "sent"
      ? "replayed"
      : "recovery_required";
  }
  async function record(state: string, status: number) {
    const result = await supabaseAdmin
      .from("idempotency_keys")
      .update({
        response_status: status,
        response_body: { state, kind: input.kind, observed_at: new Date().toISOString() },
      })
      .eq("key", key)
      .eq("scope", scope)
      .select("key")
      .maybeSingle();
    if (result.error || !result.data) throw new Error("appointment_delivery_receipt_failed");
  }

  let delivery: Awaited<ReturnType<typeof sendTextForShop>>;
  try {
    // POST retries could duplicate a message after a lost provider response.
    delivery = await sendTextForShop(input.shopId, input.phone, input.text, { retries: 0 });
  } catch {
    await record("delivery_uncertain", 409);
    return "recovery_required";
  }
  if (!delivery.sent) {
    if (noDispatchReasons.has(delivery.skipped ?? "")) {
      // These outcomes occur before sendText is invoked; retry is safe.
      const released = await supabaseAdmin
        .from("idempotency_keys")
        .delete()
        .eq("key", key)
        .eq("scope", scope)
        .select("key")
        .maybeSingle();
      if (released.error || !released.data) throw new Error("appointment_delivery_release_failed");
      return "skipped";
    }
    await record("delivery_uncertain", 409);
    return "recovery_required";
  }

  // Preserve the acknowledgement before the independent appointment marker.
  // If either write fails, the claim stays locked and the job reports failure.
  await record("provider_acknowledged", 202);
  const deliveredAt = new Date().toISOString();
  const markerPatch =
    input.kind === "review"
      ? { review_request_sent_at: deliveredAt }
      : input.kind === "confirmation"
        ? { confirmation_sent_at: deliveredAt }
        : input.kind === "reminder_24h"
          ? { reminder_24h_sent_at: deliveredAt }
          : input.kind === "reminder_2h"
            ? { reminder_2h_sent_at: deliveredAt }
            : null;
  if (markerPatch) {
    const marked = await supabaseAdmin
      .from("appointments")
      .update(markerPatch)
      .eq("id", input.appointmentId)
      .eq("shop_id", input.shopId)
      .select("id")
      .maybeSingle();
    if (marked.error || !marked.data) throw new Error("appointment_delivery_marker_failed");
  }
  await record("sent", 200);
  return "sent";
}
