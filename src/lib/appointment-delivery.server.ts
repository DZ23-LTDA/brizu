import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { sendTextForShop } from "@/lib/atendimento/evolution.server";
import { EM_ABERTO } from "@/lib/estados-agendamento";
import { OPERACIONAL, type FinalidadeDoEnvio } from "@/lib/atendimento/finalidade-do-envio";

type AppointmentDeliveryKind =
  | "review"
  | "confirmation"
  | "reminder_24h"
  | "reminder_2h"
  | "custom_reminder";
/**
 * "skipped": não era para sair (escolha da pessoa, loja sem WhatsApp). "nao_saiu": nada saiu por falha NOSSA
 * (portão do envio fora, provedor sem configuração); a reserva volta, mas quem chama conta como falha.
 */
export type ResultadoDaEntrega = "sent" | "skipped" | "replayed" | "recovery_required" | "nao_saiu";
const falhasNossas = new Set(["provider_not_configured", "portao_indisponivel"]);
const semEnvio = (motivo: string | undefined) =>
  falhasNossas.has(motivo ?? "") ? ("nao_saiu" as const) : ("skipped" as const);
type AppointmentDeliveryResult = ResultadoDaEntrega;
const scope = "barber_appointment_delivery_v1";
const noDispatchReasons = new Set([
  "shop_not_found",
  "no_instance",
  "not_connected",
  "provider_not_configured",
  // o portão do envio (F27-10) recusou antes de qualquer POST: nada saiu
  "envio_bloqueado",
  "numero_saiu_da_conta",
  "portao_indisponivel",
]);

/**
 * A chave da reserva durável de um envio. UM lugar só: um atendimento é um lembrete (chave por
 * appointment_id). O WhatsApp fica exatamente como sempre (sem canal na chave), para as reservas já
 * gravadas continuarem valendo; aviso no aparelho e e-mail levam o canal.
 */
function chaveDaEntrega(
  shopId: string,
  appointmentId: string,
  discriminator: string,
  canal?: "push" | "email",
): string {
  const base = `barber-appointment-delivery:v1:${shopId}:${appointmentId}:${discriminator}`;
  return canal ? `${base}:${canal}` : base;
}

/**
 * Reserva e envio por um canal além do WhatsApp. `enviar` diz o que aconteceu: "entregue" fecha a reserva;
 * "nada_saiu" (certeza de que o provedor não recebeu) solta a reserva para tentar de novo; "incerto" a mantém
 * fechada (nunca reenvia sozinho).
 */
export async function entregarPorCanal(input: {
  shopId: string;
  appointmentId: string;
  kind: "reminder_24h" | "reminder_2h";
  canal: "push" | "email";
  enviar: () => Promise<"entregue" | "nada_saiu" | "falhou" | "incerto">;
}): Promise<ResultadoDaEntrega> {
  const key = chaveDaEntrega(input.shopId, input.appointmentId, input.kind, input.canal);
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

  let desfecho: "entregue" | "nada_saiu" | "falhou" | "incerto";
  try {
    desfecho = await input.enviar();
  } catch {
    desfecho = "incerto";
  }
  if (desfecho === "nada_saiu" || desfecho === "falhou") {
    const released = await supabaseAdmin
      .from("idempotency_keys")
      .delete()
      .eq("key", key)
      .eq("scope", scope)
      .select("key")
      .maybeSingle();
    if (released.error || !released.data) throw new Error("appointment_delivery_release_failed");
    return desfecho === "falhou" ? "nao_saiu" : "skipped";
  }
  const sent = desfecho === "entregue";
  const result = await supabaseAdmin
    .from("idempotency_keys")
    .update({
      response_status: sent ? 200 : 409,
      response_body: {
        state: sent ? "sent" : "delivery_uncertain",
        kind: input.kind,
        observed_at: new Date().toISOString(),
      },
    })
    .eq("key", key)
    .eq("scope", scope)
    .select("key")
    .maybeSingle();
  if (result.error || !result.data) throw new Error("appointment_delivery_receipt_failed");
  return sent ? "sent" : "recovery_required";
}

/** A trava dura mais que o orçamento de uma execução (4 min); vencida, outra pode tomar. */
const VALIDADE_DA_TRAVA_MS = 10 * 60_000;

/**
 * Uma execução por vez cuida do lembrete de um atendimento: sem isso, duas rodadas sobrepostas poderiam
 * entregar por canais diferentes. Devolve a função que solta a trava, ou null se outra a segura.
 */
export async function travarLembrete(
  shopId: string,
  appointmentId: string,
  kind: "reminder_24h" | "reminder_2h",
): Promise<(() => Promise<void>) | null> {
  const key = `${chaveDaEntrega(shopId, appointmentId, kind)}:trava`;
  // o vencimento identifica quem pegou a trava: só esse solta
  let vence = "";
  const tentar = () => {
    vence = new Date(Date.now() + VALIDADE_DA_TRAVA_MS).toISOString();
    return supabaseAdmin.from("idempotency_keys").insert({
      key,
      scope,
      expires_at: vence,
      response_status: 202,
      response_body: { state: "locked", kind },
    });
  };
  let claim = await tentar();
  if (claim.error?.code === "23505") {
    const vencida = await supabaseAdmin
      .from("idempotency_keys")
      .delete()
      .eq("key", key)
      .eq("scope", scope)
      .lt("expires_at", new Date().toISOString());
    if (vencida.error) throw new Error("appointment_delivery_claim_failed");
    claim = await tentar();
    if (claim.error?.code === "23505") return null;
  }
  if (claim.error) throw new Error("appointment_delivery_claim_failed");
  return async () => {
    const solta = await supabaseAdmin
      .from("idempotency_keys")
      .delete()
      .eq("key", key)
      .eq("scope", scope)
      .eq("expires_at", vence);
    if (solta.error) throw new Error("appointment_delivery_release_failed");
  };
}

/** Quais canais além do WhatsApp já têm reserva (enviado ou sem confirmação) para este lembrete. */
export async function canaisJaReservados(
  shopId: string,
  appointmentId: string,
  kind: "reminder_24h" | "reminder_2h",
): Promise<{ push: boolean; email: boolean }> {
  const push = chaveDaEntrega(shopId, appointmentId, kind, "push");
  const email = chaveDaEntrega(shopId, appointmentId, kind, "email");
  const { data, error } = await supabaseAdmin
    .from("idempotency_keys")
    .select("key")
    .eq("scope", scope)
    .in("key", [push, email]);
  if (error) throw new Error("appointment_delivery_claim_read_failed");
  const chaves = (data ?? []).map((r) => r.key);
  return { push: chaves.includes(push), email: chaves.includes(email) };
}

/** Marca o lembrete como enviado (só se ainda não estiver marcado). */
export async function marcarLembreteEnviado(
  shopId: string,
  appointmentId: string,
  kind: "reminder_24h" | "reminder_2h",
): Promise<void> {
  const coluna = kind === "reminder_24h" ? "reminder_24h_sent_at" : "reminder_2h_sent_at";
  const marked = await supabaseAdmin
    .from("appointments")
    .update(
      coluna === "reminder_24h_sent_at"
        ? { reminder_24h_sent_at: new Date().toISOString() }
        : { reminder_2h_sent_at: new Date().toISOString() },
    )
    .eq("id", appointmentId)
    .eq("shop_id", shopId)
    .is(coluna, null)
    .select("id");
  if (marked.error) throw new Error("appointment_delivery_marker_failed");
}

/** A mensagem ainda cabe no limite do dia do número? Sem resposta do banco, não envia: a fila tenta de novo. */
export async function avisoDaReservaLiberado(
  appointmentId: string,
  tipo: string,
): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("brizu_aviso_da_reserva_liberado", {
    _appointment_id: appointmentId,
    _tipo: tipo,
  });
  if (error || typeof data !== "boolean") throw new Error("appointment_delivery_limit_failed");
  return data;
}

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
  // reserva feita sem entrar na conta: no máximo 2 mensagens por dia para o número (3411). O pedido de avaliação
  // vem depois do atendimento e não conta
  if (
    input.kind !== "review" &&
    !(await avisoDaReservaLiberado(input.appointmentId, discriminator))
  )
    return "skipped";
  const key = chaveDaEntrega(input.shopId, input.appointmentId, discriminator);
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
      return semEnvio(delivery.skipped);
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
      return { result: semEnvio(delivery.skipped), cobertos: ids };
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
