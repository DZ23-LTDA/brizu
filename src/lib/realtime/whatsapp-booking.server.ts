/**
 * DZ23 Realtime Orchestration — WhatsApp Booking Flow
 *
 * Implements real booking via WhatsApp through the Core Booking service.
 * WHATSAPP_BOOKING_USES_CORE_API=true
 *
 * Flow:
 * 1. Parse intent from WhatsApp message (service, professional, date, time, client)
 * 2. Check server-authoritative availability
 * 3. On confirm: call core booking RPC (same as web/admin)
 * 4. On conflict: do NOT fake success — offer next available slots
 * 5. Idempotency key per conversation/operation
 */

import {
  comoUuid,
  createBooking,
  repeticaoDaReserva,
  type BookingResult,
} from "./booking-core.server";
import { assertSlotAvailable } from "@/lib/quest/booking-guard.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { createRequestContext, setRequestContext } from "./correlation.server";
import { logEvent, metricCounter, METRICS } from "./observability.server";
import { DEFAULT_TZ, formatTimeLocal, formatDateTimeLocal } from "@/lib/datetime";
import { zonedLocalEpoch } from "@/lib/availability.server";

// ─── Types ─────────────────────────────────────────────────────────────────

export interface WhatsAppBookingIntent {
  shopId: string;
  serviceId: string;
  professionalId: string | "any"; // "any" means any available professional
  date: string; // YYYY-MM-DD
  time: string; // HH:mm
  guestName: string;
  guestPhone: string;
  guestEmail?: string;
  conversationId: string; // WhatsApp conversation ID for idempotency
}

export type WhatsAppBookingResult =
  | { ok: true; appointmentId: string; message: string }
  | {
      ok: false;
      error:
        | "slot_unavailable"
        | "no_professional_available"
        | "booking_conflict"
        | "validation_error"
        | "internal_error";
      message: string;
      nextSlots?: string[];
    };

// ─── Intent Parsing ─────────────────────────────────────────────────────────

/**
 * Parse a WhatsApp booking intent from a natural language message.
 * In production: this would use an AI/LLM to extract structured data.
 * For now: expects structured input from the WhatsApp connector.
 */
/**
 * Instante de início do pedido. ÚNICA fonte do cálculo: é o starts_at que a
 * reserva grava (via parseBookingIntent) e o que a checagem durável compara —
 * os dois lados nunca divergem em fuso ou formato.
 *
 * Data e hora do pedido são hora de parede da loja, no fuso de shops.timezone
 * (o mesmo que o motor de horários usa). Antes, `new Date("AAAA-MM-DDTHH:MM:00")`
 * usava o fuso do processo: no servidor (UTC) um pedido das 10:00 virava 07:00
 * de Brasília. Hora inexistente ou data inválida dá Date inválido.
 */
export function instanteDoPedido(
  input: Pick<WhatsAppBookingIntent, "date" | "time">,
  fuso: string = DEFAULT_TZ,
): Date {
  const valido =
    /^\d{4}-\d{2}-\d{2}$/.test(input.date ?? "") && /^\d{2}:\d{2}$/.test(input.time ?? "");
  const epoch = valido ? zonedLocalEpoch(input.date, input.time, fuso) : null;
  return new Date(epoch ?? Number.NaN);
}

export function parseBookingIntent(
  input: WhatsAppBookingIntent,
  fuso: string = DEFAULT_TZ,
): {
  valid: boolean;
  error?: string;
  startsAt?: string;
  endsAt?: string;
} {
  // Validate date/time
  const startsAt = instanteDoPedido(input, fuso);
  if (isNaN(startsAt.getTime())) {
    return { valid: false, error: "invalid_date_time" };
  }

  // Check if date is in the past
  if (startsAt.getTime() < Date.now()) {
    return { valid: false, error: "past_date_time" };
  }

  return { valid: true, startsAt: startsAt.toISOString() };
}

// ─── Core WhatsApp Booking ──────────────────────────────────────────────────

/**
 * Execute a WhatsApp booking through the Core Booking service.
 *
 * This is the authoritative entry point for WhatsApp-originated bookings.
 * It does NOT create a parallel booking — it uses the same RPC as web/admin.
 *
 * @param intent Parsed booking intent from WhatsApp
 * @param serviceDurationMinutes Duration of the service (from DB)
 * @returns WhatsAppBookingResult
 */
export async function executeWhatsAppBooking(
  pedidoRecebido: WhatsAppBookingIntent,
  serviceDurationMinutes: number,
): Promise<WhatsAppBookingResult> {
  // Forma canônica da conversa, UMA vez, na entrada: a mesma conversa com
  // espaços diferentes geraria outra chave e outro marcador, e a repetição
  // depois das 24 h da chave não acharia a reserva anterior.
  const intent: WhatsAppBookingIntent = {
    ...pedidoRecebido,
    // ausente ou não texto vira "" e o núcleo recusa (validation_error)
    conversationId:
      typeof pedidoRecebido.conversationId === "string" ? pedidoRecebido.conversationId.trim() : "",
  };
  // sem conversa não há chave nem marcador: recusa antes de qualquer consulta
  if (!intent.conversationId) {
    return {
      ok: false,
      error: "validation_error",
      message: "Não conseguimos identificar a conversa. Envie a mensagem de novo.",
    };
  }
  // Fuso da loja, o mesmo do motor de horários: o instante da checagem durável
  // e o da reserva saem dele. Sem fuso válido o motor não oferece horário, e
  // aqui também não se reserva (falha temporária).
  const fuso = await fusoDaLoja(intent.shopId);
  if (fuso === "erro") return falhaAoConferir();
  // Setup correlation context
  // A chave identifica o PEDIDO: conversa, data, hora, serviço e profissional
  // pedidos ("any" inclusive). Sem serviço e profissional, outro serviço no mesmo
  // horário e conversa seria tratado como repetição e devolveria a reserva antiga.
  // Cada parte codificada e separada por "|" (que a codificação nunca produz):
  // nenhuma combinação de textos de conversa/data/hora colide com outro pedido.
  const chaveBase = [
    "wa",
    intent.conversationId,
    intent.date,
    intent.time,
    intent.serviceId,
    intent.professionalId,
  ]
    .map((parte) => encodeURIComponent(parte))
    .join("|");
  const ctx = createRequestContext({
    source: "whatsapp",
    idempotencyKey: chaveBase,
    tenantId: intent.shopId,
  });
  setRequestContext(ctx);

  // Repetição do mesmo pedido (mesma conversa, data e hora): reconhecida ANTES
  // de validar a data e de procurar profissional livre — numa repetição o
  // horário já está ocupado pela própria reserva, e com profissional "any" a
  // busca voltaria vazia antes de chegar aqui. Repõe o histórico, se faltou.
  //
  // Se a reserva daquela chave foi cancelada (ou teve falta), o mesmo pedido é
  // uma remarcação legítima: segue como pedido novo com chave derivada
  // (`…|apos|<id cancelado>`), que também é idempotente — repetir a remarcação
  // devolve a nova reserva. Sem isso, quem cancela nunca conseguiria marcar de
  // novo o mesmo horário pela mesma conversa.
  let idempotencyKey = chaveBase;
  let livre = false;
  // 21 consultas: a chave original e até 20 remarcações seguidas
  for (let volta = 0; volta <= 20 && !livre; volta++) {
    const jaReservado = await repeticaoDaReserva(intent.shopId, idempotencyKey);
    if (jaReservado === "erro") {
      // sem saber se é repetição, não segue como pedido novo (recusaria por
      // horário ocupado uma reserva que já existe) nem emite eventos
      return falhaAoConferir();
    }
    if (!jaReservado) {
      livre = true;
      break;
    }
    const situacao = await situacaoDaReserva(jaReservado, intent.shopId);
    if (situacao === "erro") return falhaAoConferir();
    if (situacao === "ativa") return confirmarRepeticao(jaReservado, intent, ctx);
    if (situacao === "sumiu") {
      // reserva apagada: como a cancelada, o horário pode ser marcado de novo
      logEvent("whatsapp_booking_replay_missing", {
        appointment_id: jaReservado,
        conversation_id: intent.conversationId,
        request_id: ctx.requestId,
      });
    }
    idempotencyKey = `${chaveBase}|apos|${encodeURIComponent(jaReservado)}`;
    ctx.idempotencyKey = idempotencyKey;
  }
  if (!livre) {
    // vinte remarcações seguidas do mesmo horário na mesma conversa: anomalia;
    // não segue sem conferir a última chave
    logEvent("whatsapp_booking_replay_chain_too_long", {
      conversation_id: intent.conversationId,
      request_id: ctx.requestId,
    });
    return falhaAoConferir();
  }

  // O registro de idempotência expira em 24 h. Sem ele, a repetição tardia (de
  // uma reserva marcada com antecedência) é reconhecida pelo histórico durável:
  // reserva ativa da mesma loja, serviço e horário cuja origem registrada é
  // esta conversa. Vale também depois de remarcações (o registro da chave
  // derivada expira do mesmo jeito; a reserva remarcada continua ativa).
  {
    const duravel = await reservaDaConversa(intent, fuso);
    if (duravel === "erro") return falhaAoConferir();
    if (duravel) return confirmarRepeticao(duravel, intent, ctx);
  }

  // Registro do pedido (WHATSAPP_BOOKING_REQUESTED) só no histórico, direto em
  // domain_events, sem a RPC emit_domain_event: nada no sistema consome esse
  // evento, e a RPC gravava três entradas no outbox a cada mensagem — inclusive
  // um push com título genérico. Sem outbox, nem duas mensagens simultâneas
  // nem repetições geram notificação; o histórico guarda cada pedido recebido.
  {
    const { error: erroPedido } = await supabaseAdmin.from("domain_events").insert({
      tenant_id: intent.shopId,
      aggregate_type: "whatsapp_booking",
      // aggregate_id é uuid; o id da conversa vem de fora (texto livre) e fica
      // no payload — cada pedido recebido é o próprio agregado
      aggregate_id: globalThis.crypto.randomUUID(),
      event_type: "WHATSAPP_BOOKING_REQUESTED",
      source: "whatsapp",
      correlation_id: comoUuid(ctx.correlationId),
      request_id: comoUuid(ctx.requestId),
      idempotency_key: idempotencyKey,
      payload: {
        shop_id: intent.shopId,
        service_id: intent.serviceId,
        professional_id: intent.professionalId,
        date: intent.date,
        time: intent.time,
        conversation_id: intent.conversationId,
      },
    });
    if (erroPedido) {
      logEvent("whatsapp_booking_request_history_failed", {
        conversation_id: intent.conversationId,
        error: erroPedido.message,
      });
    }
  }

  // Parse and validate intent
  const parsed = parseBookingIntent(intent, fuso);
  if (!parsed.valid || !parsed.startsAt) {
    return {
      ok: false,
      error: "validation_error",
      message: `Data/horário inválido: ${parsed.error}`,
    };
  }

  const startsAt = parsed.startsAt;
  const endsAt = new Date(
    new Date(startsAt).getTime() + serviceDurationMinutes * 60_000,
  ).toISOString();

  // If "any" professional, find an available one
  let professionalId = intent.professionalId;
  if (professionalId === "any") {
    const foundProf = await findAvailableProfessional(
      intent.shopId,
      intent.serviceId,
      startsAt,
      endsAt,
    );
    // "erro" = não deu para ler os profissionais ou conferir a agenda de algum
    // (check_failed) sem achar outro livre: falha temporária, nunca vira UUID
    if (foundProf === "erro") return falhaAoConferir();
    if (!foundProf) {
      metricCounter(METRICS.WHATSAPP_BOOKING_CONFLICTS, 1);
      return {
        ok: false,
        error: "no_professional_available",
        message: "Nenhum profissional disponível neste horário. Tente outro horário.",
      };
    }
    professionalId = foundProf;
  }

  // Call Core Booking (same RPC as web/admin)
  const result: BookingResult = await createBooking({
    shopId: intent.shopId,
    professionalId,
    serviceId: intent.serviceId,
    startsAt,
    endsAt,
    source: "whatsapp",
    guest: {
      name: intent.guestName,
      phone: intent.guestPhone,
      email: intent.guestEmail,
    },
    idempotencyKey,
    correlationId: ctx.correlationId,
    requestId: ctx.requestId,
    // reserva e marcador de origem na mesma transação (book_appointment_whatsapp)
    whatsappConversationId: intent.conversationId,
  });

  // Handle idempotent replay
  if (!result.ok && result.error === "idempotent_replay") {
    // repetição que só apareceu dentro da reserva (pedido simultâneo)
    const situacao = await situacaoDaReserva(result.replay.appointmentId, intent.shopId);
    if (situacao === "ativa") return confirmarRepeticao(result.replay.appointmentId, intent, ctx);
    if (situacao === "erro") return falhaAoConferir();
    return {
      ok: false,
      error: "booking_conflict",
      // a próxima mensagem cai na checagem inicial, que remarca com chave nova
      message: "Não deu para concluir agora. Envie o pedido de novo para marcar esse horário.",
    };
  }

  if (!result.ok) {
    metricCounter(METRICS.WHATSAPP_BOOKING_CONFLICTS, 1);

    // On conflict: do NOT fake success — offer next available slots
    if (result.error === "slot_taken" || result.error === "google_busy") {
      const nextSlots = result.nextAvailable ?? [];
      const slotsMessage =
        nextSlots.length > 0
          ? `Próximos horários disponíveis: ${nextSlots
              .slice(0, 3)
              .map((s) => formatTimeLocal(s, fuso))
              .join(", ")}`
          : "Não há horários disponíveis nas próximas 3 faixas.";

      return {
        ok: false,
        error: "booking_conflict",
        message: `Este horário não está mais disponível. ${slotsMessage}`,
        nextSlots: nextSlots,
      };
    }

    // falha ao conferir a agenda (banco) é temporária, não conflito de horário
    if (result.rawError === "check_failed" || result.rawError === "idempotency_check_failed")
      return falhaAoConferir();

    // o código interno do erro fica no log, nunca na mensagem ao cliente
    logEvent("whatsapp_booking_failed", { error: result.error, raw: result.rawError });
    return {
      ok: false,
      error: "booking_conflict",
      message: "Não foi possível agendar esse horário. Tente outro horário.",
    };
  }

  // Sucesso. Tudo já foi gravado numa transação só: as notificações (tempo
  // real, Google e push) pelo trigger trg_appointment_event e o marcador de
  // origem WHATSAPP_BOOKING_CREATED pela RPC book_appointment_whatsapp. Se o
  // marcador falhasse, a reserva teria sido desfeita junto.
  metricCounter(METRICS.WHATSAPP_BOOKING_SUCCESSES, 1);
  logEvent("whatsapp_booking_created", {
    appointment_id: result.appointmentId,
    conversation_id: intent.conversationId,
    professional_id: professionalId,
    service_id: intent.serviceId,
    starts_at: startsAt,
    request_id: ctx.requestId,
  });

  return {
    ok: true,
    appointmentId: result.appointmentId,
    message: `Agendamento confirmado para ${formatDateTimeLocal(startsAt, fuso)}.`,
  };
}

// ─── Repetição do pedido ──────────────────────────────────────────────────

/**
 * Situação da reserva apontada por uma repetição, conferida sempre (venha a
 * repetição da checagem inicial ou de dentro de createBooking): só "ativa" é
 * confirmada de novo; cancelada ou com falta ("encerrada") nunca é "já
 * confirmado". Filtra pela loja do pedido.
 */
async function situacaoDaReserva(
  appointmentId: string,
  shopId: string,
): Promise<"ativa" | "encerrada" | "sumiu" | "erro"> {
  const { data: atual, error } = await supabaseAdmin
    .from("appointments")
    .select("id, status")
    .eq("id", appointmentId)
    .eq("shop_id", shopId)
    .maybeSingle();
  if (error) {
    logEvent("whatsapp_booking_replay_read_failed", {
      appointment_id: appointmentId,
      error: error.message,
    });
    return "erro";
  }
  if (!atual) return "sumiu";
  // A MESMA regra da RPC de reserva (book_appointment_guest conta como ocupado
  // todo status fora de canceled/no_show): só cancelada ou com falta libera o
  // horário para remarcar; qualquer outro status, inclusive concluída (horário
  // passado) ou um estado novo, é a mesma reserva — repetição.
  return atual.status === "canceled" || atual.status === "no_show" ? "encerrada" : "ativa";
}

/**
 * Reserva ativa desta conversa para o mesmo serviço e horário, pelo histórico
 * durável (WHATSAPP_BOOKING_CREATED, que não expira como o registro de
 * idempotência). A busca começa pelo histórico DESTA conversa e serviço —
 * conjunto pequeno — e só então confere cada reserva (loja, horário, status):
 * não depende de quantas reservas outras pessoas têm no mesmo horário.
 * Data/hora inválida: null (o fluxo normal recusa depois).
 */
/** Tamanho do lote da checagem durável (paginada até o fim do histórico). */
const LOTE_HISTORICO = 100;

async function reservaDaConversa(
  intent: WhatsAppBookingIntent,
  fuso: string,
): Promise<string | null | "erro"> {
  const inicio = instanteDoPedido(intent, fuso);
  if (isNaN(inicio.getTime())) return null;
  // Só o instante no fuso da loja. Não há compatibilidade com a regra antiga
  // (fuso do processo): a produção ainda não tem reserva gravada por ela, e
  // aceitar os dois instantes casaria um pedido das 13:00 com uma reserva
  // correta das 10:00 (13:00Z).
  // Lotes do histórico desta conversa e serviço, do mais recente ao mais
  // antigo, até achar a reserva ou acabar o histórico — nada fica de fora; cada
  // lote é resolvido com uma única consulta às reservas.
  for (let desde = 0; ; desde += LOTE_HISTORICO) {
    const { data: historico, error } = await supabaseAdmin
      .from("domain_events")
      .select("aggregate_id")
      .eq("tenant_id", intent.shopId)
      .eq("event_type", "WHATSAPP_BOOKING_CREATED")
      .eq("payload->>conversation_id", intent.conversationId)
      .eq("payload->>service_id", intent.serviceId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(desde, desde + LOTE_HISTORICO - 1);
    if (error) {
      logEvent("whatsapp_booking_durable_check_failed", { error: error.message });
      return "erro";
    }
    const ids = ((historico ?? []) as Array<{ aggregate_id: string }>).map((h) => h.aggregate_id);
    if (ids.length === 0) return null;
    const { data: reservas, error: erroAg } = await supabaseAdmin
      .from("appointments")
      .select("id, status, starts_at, professional_id")
      .in("id", ids)
      .eq("shop_id", intent.shopId);
    if (erroAg) {
      logEvent("whatsapp_booking_durable_check_failed", { error: erroAg.message });
      return "erro";
    }
    for (const ag of (reservas ?? []) as Array<{
      id: string;
      status: string;
      starts_at: string;
      professional_id: string;
    }>) {
      if (ag.status === "canceled" || ag.status === "no_show") continue;
      if (new Date(ag.starts_at).getTime() !== inicio.getTime()) continue;
      // profissional específico: só a reserva com ele é repetição deste pedido
      if (intent.professionalId !== "any" && ag.professional_id !== intent.professionalId) continue;
      return ag.id;
    }
    if (ids.length < LOTE_HISTORICO) return null;
  }
}

/** shops.timezone válido, ou "erro" (falha de leitura, vazio ou fuso inexistente). */
async function fusoDaLoja(shopId: string): Promise<string | "erro"> {
  const { data, error } = await supabaseAdmin
    .from("shops")
    .select("timezone")
    .eq("id", shopId)
    .maybeSingle();
  const fuso = (data as { timezone?: string | null } | null)?.timezone?.trim() ?? "";
  if (error || !fuso) {
    logEvent("whatsapp_booking_shop_timezone_unavailable", { shop_id: shopId });
    return "erro";
  }
  try {
    new Intl.DateTimeFormat("en", { timeZone: fuso });
    return fuso;
  } catch {
    logEvent("whatsapp_booking_shop_timezone_unavailable", { shop_id: shopId });
    return "erro";
  }
}

function falhaAoConferir(): WhatsAppBookingResult {
  return {
    ok: false,
    error: "internal_error",
    message: "Não conseguimos conferir seu pedido agora. Tente de novo em instantes.",
  };
}

/** Repetição de uma reserva ativa: confirma de novo e repõe o histórico, se faltou. */
async function confirmarRepeticao(
  appointmentId: string,
  intent: WhatsAppBookingIntent,
  ctx: { correlationId: string; requestId: string },
): Promise<WhatsAppBookingResult> {
  logEvent("whatsapp_booking_replay", {
    appointment_id: appointmentId,
    conversation_id: intent.conversationId,
    request_id: ctx.requestId,
  });
  // sem o marcador garantido, não confirma: o cliente tenta de novo e o reparo
  // roda outra vez (a reserva já existe; a repetição nunca cria outra)
  if (!(await registrarOrigemWhatsApp(appointmentId, intent, ctx))) return falhaAoConferir();
  return {
    ok: true,
    appointmentId,
    message: "Seu agendamento para esse horário já está registrado.",
  };
}

// ─── Histórico da origem WhatsApp ─────────────────────────────────────────

/**
 * Grava em domain_events que a reserva veio do WhatsApp, uma vez por
 * agendamento. Direto na tabela, sem a RPC emit_domain_event: a RPC grava
 * sempre os três canais no outbox, e o trigger da reserva já gravou os dela
 * (antes saíam dois Google e dois push). domain_events não tem trigger nem
 * leitor que publique. Usada só nas REPETIÇÕES, como reparo: na reserva nova
 * o marcador já é gravado pela RPC book_appointment_whatsapp, na mesma
 * transação (migração 20261124001450). Os dados vêm do agendamento gravado,
 * não do pedido — numa repetição o pedido pode ser outro.
 */
async function registrarOrigemWhatsApp(
  appointmentId: string,
  intent: WhatsAppBookingIntent,
  ctx: { correlationId: string; requestId: string },
): Promise<boolean> {
  const { data: existe, error: erroLeitura } = await supabaseAdmin
    .from("domain_events")
    .select("id")
    .eq("tenant_id", intent.shopId)
    .eq("aggregate_id", appointmentId)
    .eq("event_type", "WHATSAPP_BOOKING_CREATED")
    .limit(1);
  if (erroLeitura) {
    // sem saber se já existe, não grava às cegas; a próxima repetição tenta de novo
    logEvent("whatsapp_booking_history_failed", {
      appointment_id: appointmentId,
      error: erroLeitura.message,
    });
    return false;
  }
  if ((existe ?? []).length > 0) return true;
  const { data: ag, error: erroAg } = await supabaseAdmin
    .from("appointments")
    .select("shop_id, professional_id, service_id, starts_at, ends_at")
    .eq("id", appointmentId)
    // só agendamento desta loja: o histórico nunca vai para outro tenant
    .eq("shop_id", intent.shopId)
    .maybeSingle();
  if (erroAg || !ag) {
    logEvent("whatsapp_booking_history_failed", {
      appointment_id: appointmentId,
      error: erroAg?.message ?? "agendamento não encontrado",
    });
    return false;
  }
  const { error } = await supabaseAdmin.from("domain_events").insert({
    tenant_id: intent.shopId,
    aggregate_type: "appointment",
    aggregate_id: appointmentId,
    event_type: "WHATSAPP_BOOKING_CREATED",
    source: "whatsapp",
    correlation_id: comoUuid(ctx.correlationId),
    request_id: comoUuid(ctx.requestId),
    payload: {
      appointment_id: appointmentId,
      shop_id: ag.shop_id,
      professional_id: ag.professional_id,
      service_id: ag.service_id,
      starts_at: ag.starts_at,
      ends_at: ag.ends_at,
      conversation_id: intent.conversationId,
    },
  });
  // 23505: outra repetição simultânea já gravou (índice único da migração
  // 20261124001440) — o histórico está lá, nada a fazer
  if (error && (error as { code?: string }).code !== "23505") {
    logEvent("whatsapp_booking_history_failed", {
      appointment_id: appointmentId,
      error: error.message,
    });
    return false;
  }
  return true;
}

// ─── Helper: Find Available Professional ──────────────────────────────────

/**
 * Find any available professional for a given service and time slot.
 */
async function findAvailableProfessional(
  shopId: string,
  serviceId: string,
  startsAt: string,
  endsAt: string,
): Promise<string | null | "erro"> {
  // Get professionals that offer this service
  const { data: professionals, error: erroProfissionais } = await supabaseAdmin
    .from("professional_services")
    .select("professional_id")
    // só profissionais desta loja (a tabela guarda shop_id)
    .eq("shop_id", shopId)
    .eq("service_id", serviceId);

  // erro de leitura não é "ninguém livre": quem chama pede nova tentativa
  if (erroProfissionais) {
    logEvent("whatsapp_booking_professionals_read_failed", { error: erroProfissionais.message });
    return "erro";
  }
  if (!professionals || professionals.length === 0) return null;

  // Primeiro profissional livre. Se a agenda de algum não pôde ser conferida
  // (check_failed) e nenhum outro estava livre, é falha temporária, não lotação.
  let conferenciaFalhou = false;
  for (const p of professionals) {
    const slot = await assertSlotAvailable(p.professional_id, startsAt, endsAt);
    if (slot.available) {
      return p.professional_id;
    }
    if (slot.reason === "check_failed") conferenciaFalhou = true;
  }

  return conferenciaFalhou ? "erro" : null;
}
