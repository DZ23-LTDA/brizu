import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { sendTextForShop } from "@/lib/atendimento/evolution.server";
import { EM_ABERTO } from "@/lib/estados-agendamento";
import { OPERACIONAL, type FinalidadeDoEnvio } from "@/lib/atendimento/finalidade-do-envio";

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
  // o portão do envio (F27-10) recusou antes de qualquer POST: nada saiu
  "envio_bloqueado",
  "portao_indisponivel",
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
  /** OBRIGATÓRIA, sem valor padrão (F27-10): o pedido de avaliação leva "avaliacao". */
  finalidade: FinalidadeDoEnvio;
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
    delivery = await sendTextForShop(input.shopId, input.phone, input.text, {
      finalidade: input.finalidade,
      retries: 0,
    });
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

/**
 * Confirmação de uma SÉRIE (tela "Repetir", R021): UMA mensagem com todas as
 * datas pendentes da série, nunca uma por repetição. A reserva é da série (a
 * chave leva o atendimento de origem) e guarda a lista de atendimentos que a
 * mensagem cobre; cada um é marcado como confirmado depois do envio.
 *
 * Uma data que entrar na série DEPOIS (fora da lista já avisada) recebe a
 * confirmação dela, sozinha, sem reenviar a série. Uma data que está na lista
 * de uma série com entrega incerta não é reenviada (recovery_required).
 *
 * Chame só com ids lidos pelo job autenticado do servidor.
 */
export async function deliverSeriesConfirmation(input: {
  shopId: string;
  /** atendimento de origem da série */
  serieId: string;
  /** o atendimento que o job está olhando agora (o primeiro da série na página) */
  appointmentId: string;
  phone: string;
  /**
   * monta o texto a partir das datas da série (ou da data avulsa, se for a que entrou depois);
   * recebe também o atendimento do primeiro horário, para o link de remarcar ou cancelar
   */
  texto: (datas: string[], primeiroId: string) => string | Promise<string>;
}): Promise<{ result: AppointmentDeliveryResult; cobertos: string[] }> {
  const key = `barber-appointment-delivery:v1:${input.shopId}:serie:${input.serieId}:confirmation`;
  const existente = await supabaseAdmin
    .from("idempotency_keys")
    .select("scope,response_status,response_body")
    .eq("key", key)
    .maybeSingle();
  if (existente.error) throw new Error("series_delivery_claim_read_failed");
  if (existente.data) {
    if (existente.data.scope !== scope) throw new Error("series_delivery_claim_read_failed");
    const body = existente.data.response_body as { ids?: string[]; state?: string } | null;
    if ((body?.ids ?? []).includes(input.appointmentId)) {
      // este atendimento já estava na mensagem da série: não sai de novo
      if (existente.data.response_status === 202 && body?.state === "provider_acknowledged") {
        // o provedor aceitou a mensagem e a marcação caiu antes de terminar:
        // termina a marcação (sem reenviar) e fecha a reserva como enviada
        const ids = body.ids ?? [];
        await marcarConfirmadas(input.shopId, ids);
        const fechada = await supabaseAdmin
          .from("idempotency_keys")
          .update({
            response_status: 200,
            response_body: {
              state: "sent",
              kind: "confirmation",
              ids,
              observed_at: new Date().toISOString(),
            },
          })
          .eq("key", key)
          .eq("scope", scope)
          .eq("response_status", 202)
          .select("key")
          .maybeSingle();
        if (fechada.error) throw new Error("series_delivery_receipt_failed");
        return { result: "replayed", cobertos: ids };
      }
      return {
        result: existente.data.response_status === 200 ? "replayed" : "recovery_required",
        cobertos: [input.appointmentId],
      };
    }
    // entrou na série depois da mensagem dela: a confirmação é só dele
    const { data: ag, error } = await supabaseAdmin
      .from("appointments")
      .select("starts_at")
      .eq("id", input.appointmentId)
      .eq("shop_id", input.shopId)
      .maybeSingle();
    if (error || !ag) throw new Error("series_delivery_appointment_read_failed");
    const result = await deliverAppointmentMessage({
      appointmentId: input.appointmentId,
      shopId: input.shopId,
      kind: "confirmation",
      phone: input.phone,
      text: await input.texto([(ag as { starts_at: string }).starts_at], input.appointmentId),
      finalidade: OPERACIONAL,
    });
    return { result, cobertos: [input.appointmentId] };
  }

  // as datas pendentes da série: as repetições e o próprio atendimento de origem
  const pendentes = async (coluna: "recurrence_parent_id" | "id") => {
    const r = await supabaseAdmin
      .from("appointments")
      .select("id, starts_at")
      .eq(coluna, input.serieId)
      .eq("shop_id", input.shopId)
      .in("status", [...EM_ABERTO])
      .is("confirmation_sent_at", null)
      .is("payment_hold_until", null)
      .gt("starts_at", new Date().toISOString());
    if (r.error) throw new Error("series_delivery_siblings_read_failed");
    return (r.data ?? []) as Array<{ id: string; starts_at: string }>;
  };
  const datas = [...(await pendentes("id")), ...(await pendentes("recurrence_parent_id"))].sort(
    (a, b) => a.starts_at.localeCompare(b.starts_at),
  );
  if (!datas.some((d) => d.id === input.appointmentId)) {
    // o atendimento olhado já não está pendente (outra execução confirmou)
    return { result: "replayed", cobertos: [input.appointmentId] };
  }
  const ids = datas.map((d) => d.id);

  const claim = await supabaseAdmin.from("idempotency_keys").insert({
    key,
    scope,
    expires_at: "infinity",
    response_status: 202,
    response_body: { state: "processing", kind: "confirmation", ids },
  });
  if (claim.error) {
    if (claim.error.code !== "23505") throw new Error("series_delivery_claim_failed");
    // outra execução pegou a série agora: esta não envia
    return { result: "recovery_required", cobertos: ids };
  }
  async function record(state: string, status: number) {
    const result = await supabaseAdmin
      .from("idempotency_keys")
      .update({
        response_status: status,
        response_body: { state, kind: "confirmation", ids, observed_at: new Date().toISOString() },
      })
      .eq("key", key)
      .eq("scope", scope)
      .select("key")
      .maybeSingle();
    if (result.error || !result.data) throw new Error("series_delivery_receipt_failed");
  }

  let delivery: Awaited<ReturnType<typeof sendTextForShop>>;
  try {
    delivery = await sendTextForShop(
      input.shopId,
      input.phone,
      await input.texto(
        datas.map((d) => d.starts_at),
        datas[0]?.id ?? input.appointmentId,
      ),
      {
        finalidade: OPERACIONAL,
        retries: 0,
      },
    );
  } catch {
    await record("delivery_uncertain", 409);
    return { result: "recovery_required", cobertos: ids };
  }
  if (!delivery.sent) {
    if (noDispatchReasons.has(delivery.skipped ?? "")) {
      const released = await supabaseAdmin
        .from("idempotency_keys")
        .delete()
        .eq("key", key)
        .eq("scope", scope)
        .select("key")
        .maybeSingle();
      if (released.error || !released.data) throw new Error("series_delivery_release_failed");
      return { result: "skipped", cobertos: ids };
    }
    await record("delivery_uncertain", 409);
    return { result: "recovery_required", cobertos: ids };
  }

  await record("provider_acknowledged", 202);
  await marcarConfirmadas(input.shopId, ids);
  await record("sent", 200);
  return { result: "sent", cobertos: ids };
}

/** Marca as datas da série num UPDATE só: nunca fica metade marcada. */
async function marcarConfirmadas(shopId: string, ids: string[]) {
  const marked = await supabaseAdmin
    .from("appointments")
    .update({ confirmation_sent_at: new Date().toISOString() })
    .in("id", ids)
    .eq("shop_id", shopId)
    .is("confirmation_sent_at", null)
    .select("id");
  if (marked.error) throw new Error("series_delivery_marker_failed");
}
