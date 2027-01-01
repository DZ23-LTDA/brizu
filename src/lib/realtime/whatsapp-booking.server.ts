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

import { NUMERO_BLOQUEADO } from "@/lib/atendimento/mensagens-whatsapp";
import { liberaHorario } from "@/lib/estados-agendamento";
import { comoUuid, createBooking, type BookingResult } from "./booking-core.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  MENSAGEM_ENCAMINHADO_PARA_EQUIPE,
  MENSAGEM_TENTE_DE_NOVO,
} from "@/lib/atendimento/ficha-pelo-whatsapp.server";
import { createRequestContext, setRequestContext } from "./correlation.server";
import { logEvent, metricCounter, METRICS } from "./observability.server";
import { formatTimeLocal, formatDateTimeLocal } from "@/lib/comum/datetime";
import { avisoDoFuso } from "@/lib/loja/fuso-da-loja";
import { zonedLocalEpoch } from "@/lib/availability.server";

// ─── Types ─────────────────────────────────────────────────────────────────

interface WhatsAppBookingIntent {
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

type WhatsAppBookingResult =
  | { ok: true; appointmentId: string; message: string }
  | {
      ok: false;
      error:
        | "slot_unavailable"
        | "no_professional_available"
        | "booking_conflict"
        | "validation_error"
        | "internal_error"
        // F23: telefone ambíguo, o atendimento foi para a equipe
        | "handoff_to_team";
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
  fuso: string,
): Date {
  const valido =
    /^\d{4}-\d{2}-\d{2}$/.test(input.date ?? "") && /^\d{2}:\d{2}$/.test(input.time ?? "");
  const epoch = valido ? zonedLocalEpoch(input.date, input.time, fuso) : null;
  return new Date(epoch ?? Number.NaN);
}

function parseBookingIntent(
  input: WhatsAppBookingIntent,
  fuso: string,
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
/**
 * Agendamento pelo WhatsApp com prazo total: nenhuma consulta (pré-verificação,
 * tentativas ou confirmação) prende a resposta além de limites.totalMs. O sinal
 * do corte chega às consultas e às RPCs que o aceitam.
 */
export async function executeWhatsAppBooking(
  pedidoRecebido: WhatsAppBookingIntent,
  serviceDurationMinutes: number,
  opcoes: { inicio?: number } = {},
): Promise<WhatsAppBookingResult> {
  // Todos os prazos contam desde `inicio` (a entrada da rota, quando
  // informado): tentativas até prazoQualquerMs; o fluxo inteiro até
  // totalMs - conferenciaMs; e a janela final (conferenciaMs) fica para
  // conferir, com sinal próprio, se uma reserva em voo chegou a gravar.
  const inicio = opcoes.inicio ?? relogio.agora();
  const intent = pedidoCanonico(pedidoRecebido);
  // marca de envio: só há o que conferir depois do corte se alguma reserva
  // chegou a ser enviada (createBooking chamado)
  const envio = { enviado: false };
  const resultado = await comPrazo(
    (sinalTotal) => executarPedido(intent, serviceDurationMinutes, sinalTotal, inicio, envio),
    limites.totalMs - limites.conferenciaMs - (relogio.agora() - inicio),
    () =>
      envio.enviado
        ? conferirDepoisDoCorte(intent, inicio + limites.totalMs)
        : (logEvent("whatsapp_booking_deadline_nothing_sent", {
            conversation_id: intent.conversationId,
          }),
          falhaAoConferir()),
  );
  return resultado;
}

/**
 * Forma canônica da conversa, UMA vez, na entrada: a mesma conversa com
 * espaços diferentes geraria outra chave e outro marcador, e a repetição
 * depois das 24 h da chave não acharia a reserva anterior.
 */
function pedidoCanonico(pedidoRecebido: WhatsAppBookingIntent): WhatsAppBookingIntent {
  return {
    ...pedidoRecebido,
    // ausente ou não texto vira "" e o núcleo recusa (validation_error)
    conversationId:
      typeof pedidoRecebido.conversationId === "string" ? pedidoRecebido.conversationId.trim() : "",
  };
}

/**
 * O corte total venceu (uma tentativa pode estar em voo). A RPC grava a
 * reserva e o marcador de origem na MESMA transação: a checagem durável da
 * conversa, com sinal e prazo próprios, diz se gravou — gravou, confirma;
 * senão (ou sem conseguir conferir), falha temporária.
 */
async function conferirDepoisDoCorte(
  intent: WhatsAppBookingIntent,
  /** instante (relogio) em que o prazo total do pedido termina */
  fimDoPrazo: number,
  /** corte de quem está acima: aborta esta conferência (a do corte assume) */
  pai?: AbortSignal,
): Promise<WhatsAppBookingResult> {
  logEvent("whatsapp_booking_deadline_reconcile", {
    conversation_id: intent.conversationId,
  });
  if (!intent.conversationId) return falhaAoConferir();
  return comPrazo(
    async (signal) => {
      const fuso = await fusoDaLoja(intent.shopId, signal);
      if (fuso === "erro") return falhaAoConferir();
      // a transação cancelada pode ainda estar commitando: confere de novo, a
      // intervalos curtos, até o fim da janela (o prazo encerra com falha)
      let gravada = await reservaDaConversa(intent, fuso, signal);
      while (!gravada || gravada === "erro") {
        await new Promise((r) => setTimeout(r, limites.intervaloConferenciaMs));
        if (signal.aborted) return falhaAoConferir();
        gravada = await reservaDaConversa(intent, fuso, signal);
      }
      const ctx = createRequestContext({
        source: "whatsapp",
        idempotencyKey: chaveDoPedido(intent),
        tenantId: intent.shopId,
      });
      return confirmarRepeticao(gravada, intent, ctx);
    },
    // nunca passa do prazo total: só o que resta dele, até conferenciaMs
    Math.min(limites.conferenciaMs, fimDoPrazo - relogio.agora()),
    () => falhaAoConferir(),
    pai,
  );
}

/**
 * A chave identifica o PEDIDO: conversa, data, hora, serviço e profissional
 * pedidos ("any" inclusive). Sem serviço e profissional, outro serviço no mesmo
 * horário e conversa seria tratado como repetição e devolveria a reserva antiga.
 * Cada parte codificada e separada por "|" (que a codificação nunca produz):
 * nenhuma combinação de textos de conversa/data/hora colide com outro pedido.
 */
function chaveDoPedido(intent: WhatsAppBookingIntent): string {
  return [
    "wa",
    intent.conversationId,
    intent.date,
    intent.time,
    intent.serviceId,
    intent.professionalId,
  ]
    .map((parte) => encodeURIComponent(parte))
    .join("|");
}

async function executarPedido(
  intent: WhatsAppBookingIntent,
  serviceDurationMinutes: number,
  sinalTotal: AbortSignal,
  inicioDasTentativas: number,
  envio: { enviado: boolean } = { enviado: false },
): Promise<WhatsAppBookingResult> {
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
  const fuso = await fusoDaLoja(intent.shopId, sinalTotal);
  if (fuso === "erro") return falhaAoConferir();
  // Setup correlation context
  const chaveBase = chaveDoPedido(intent);
  const ctx = createRequestContext({
    source: "whatsapp",
    idempotencyKey: chaveBase,
    tenantId: intent.shopId,
  });
  setRequestContext(ctx);

  // Repetição do mesmo pedido (reentrega do webhook): reconhecida ANTES de
  // validar a data e de procurar profissional livre — numa repetição o horário
  // já está ocupado pela própria reserva, e com profissional "any" a busca
  // voltaria vazia. A fonte é o histórico durável: a RPC grava o marcador de
  // origem WHATSAPP_BOOKING_CREATED na MESMA transação da reserva, e ele não
  // expira. Reserva ativa da mesma loja, serviço e horário cuja origem é esta
  // conversa = repetição; cancelada ou com falta não conta (o mesmo pedido é
  // uma reserva nova).
  //
  // Não há pré-checagem pela chave: check_idempotency lê idempotency_records,
  // que o WhatsApp não grava (a chave da reserva mora em idempotency_keys, dentro
  // da RPC). A própria RPC resolve a chave sob trava: devolve a reserva gravada
  // enquanto ela está viva e, se foi cancelada ou apagada, reserva de novo e
  // aponta a chave para a reserva nova (migração 20261124001760).
  const idempotencyKey = chaveBase;
  {
    const duravel = await reservaDaConversa(intent, fuso, sinalTotal);
    if (duravel === "erro") return falhaAoConferir();
    if (duravel) return confirmarRepeticao(duravel, intent, ctx);
  }

  // Registro do pedido (WHATSAPP_BOOKING_REQUESTED) só no histórico, direto em
  // domain_events, sem a RPC emit_domain_event: nada no sistema consome esse
  // evento, e a RPC gravava três entradas no outbox a cada mensagem — inclusive
  // um push com título genérico. Sem outbox, nem duas mensagens simultâneas
  // nem repetições geram notificação; o histórico guarda cada pedido recebido.
  {
    const { error: erroPedido } = await comSinalDaConsulta(
      supabaseAdmin.from("domain_events").insert({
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
      }),
      sinalTotal,
    );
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
  const fimCom = (duracaoMin: number) =>
    new Date(new Date(startsAt).getTime() + duracaoMin * 60_000).toISOString();

  // "Qualquer profissional": tenta os profissionais do serviço um por vez, na
  // ordem, e para no primeiro que reservar. createBooking já roda a guarda do
  // Google; a RPC vê agendamentos comuns e bloqueios da agenda. Ocupado
  // (slot_taken/google_busy) ou agenda sem conferência (check_failed) passa ao
  // próximo. A mesma chave serve às tentativas: a RPC serializa a chave
  // (pg_advisory_xact_lock) e só a grava quando a reserva dá certo; uma entrega
  // repetida do mesmo pedido recebe a resposta gravada, não outra reserva.
  const qualquer = intent.professionalId === "any";

  // Call Core Booking (same RPC as web/admin). "Qualquer": lê os profissionais
  // em páginas (leitura sempre limitada) e continua até reservar ou acabar a
  // lista — nenhum profissional livre fica sem tentativa.
  let result!: BookingResult;
  let profissionalReservado: string | null = null;
  let conferenciaFalhou = false;
  let algumTentado = false;
  let prazoEsgotado = false;
  // cursor da paginação: último professional_id lido (keyset, não offset —
  // uma mudança na lista entre páginas não faz pular ninguém)
  let depoisDe: string | null = null;
  const jaTentados = new Set<string>();
  paginas: for (let pagina = 0; ; pagina += 1) {
    // duração própria do profissional no serviço; nula: a recebida (a do serviço ou a de quem foi pedido)
    let lote: Array<{ id: string; duracaoMin: number | null }>;
    if (qualquer) {
      // prazo também antes de ler a próxima página
      if (algumTentado && restante(inicioDasTentativas) <= 0) {
        prazoEsgotado = true;
        break;
      }
      const doServico = await comPrazo(
        (signal) => profissionaisDoServico(intent.shopId, intent.serviceId, depoisDe, signal),
        restante(inicioDasTentativas),
        () => "prazo" as const,
        sinalTotal,
      );
      if (doServico === "prazo") {
        prazoEsgotado = true;
        break;
      }
      if (doServico === "erro") return falhaAoConferir();
      depoisDe = doServico.length > 0 ? doServico[doServico.length - 1]!.id : depoisDe;
      lote = doServico.filter((p) => !jaTentados.has(p.id));
      if (doServico.length === 0) break;
    } else {
      lote = pagina === 0 ? [{ id: intent.professionalId, duracaoMin: null }] : [];
    }
    if (lote.length === 0) break;
    for (const { id: candidato, duracaoMin } of lote) {
      // orçamento de tempo do pedido: não é "ninguém livre", é tentar de novo
      if (qualquer && algumTentado && restante(inicioDasTentativas) <= 0) {
        prazoEsgotado = true;
        break paginas;
      }
      algumTentado = true;
      jaTentados.add(candidato);
      // corte garantido no tempo que resta: o sinal cancela a guarda do Google e
      // a RPC; se ainda assim não voltar, a corrida encerra a tentativa
      result = await comPrazo(
        (signal) => {
          envio.enviado = true;
          return createBooking({
            shopId: intent.shopId,
            professionalId: candidato,
            serviceId: intent.serviceId,
            startsAt,
            endsAt: fimCom(duracaoMin ?? serviceDurationMinutes),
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
            // no "qualquer", sugestões de horário só fariam custo a cada tentativa
            semSugestoes: qualquer,
            signal,
          });
        },
        restante(inicioDasTentativas),
        () => ({ ok: false, error: "book_failed", rawError: PRAZO_ESGOTADO }) as BookingResult,
        sinalTotal,
      );
      if (!result.ok && result.error === "book_failed" && result.rawError === PRAZO_ESGOTADO) {
        prazoEsgotado = true;
        break paginas;
      }
      if (result.ok) {
        profissionalReservado = candidato;
        break paginas;
      }
      const semConferir = result.error === "book_failed" && result.rawError === "check_failed";
      if (semConferir) conferenciaFalhou = true;
      if (!(qualquer && ocupadoOuSemConferir(result))) break paginas;
    }
    if (!qualquer) break;
  }
  // Prazo esgotado sem resposta de reserva. A RPC pode ter gravado no limite do
  // prazo (o corte venceu a corrida): o marcador de origem é gravado na MESMA
  // transação da reserva, então a checagem durável da conversa diz a verdade —
  // reservou, confirma; senão, falha temporária (vale para "qualquer" e para
  // profissional específico).
  if (prazoEsgotado) {
    // nenhuma reserva chegou a ser enviada: nada em voo para conferir
    if (!envio.enviado) return falhaAoConferir();
    return conferirDepoisDoCorte(intent, inicioDasTentativas + limites.totalMs, sinalTotal);
  }
  if (!algumTentado) return nenhumProfissionalLivre();

  // "qualquer" sem reserva. Precedência: a chave já usada por outra entrega do
  // mesmo pedido (reconhece a reserva); depois qualquer falha temporária
  // (conferência sem leitura ou prazo esgotado), mesmo que o último erro tenha
  // sido outro; por fim, todos ocupados/recusados = ninguém livre.
  if (qualquer && !result.ok) {
    if (result.error === "book_failed" && result.rawError === "idempotency_key_reused") {
      const mesma = await reservaDaConversa(intent, fuso, sinalTotal);
      if (mesma && mesma !== "erro") return confirmarRepeticao(mesma, intent, ctx);
      return falhaAoConferir();
    }
    // recusa definitiva da LOJA (ex.: fora do expediente) vale para todos e
    // prevalece sobre a conferência falha de um profissional anterior
    const recusaDaLoja =
      result.error === "book_failed" && RECUSA_DA_LOJA.has(result.rawError ?? "");
    if ((conferenciaFalhou || prazoEsgotado) && !recusaDaLoja) return falhaAoConferir();
    if (ocupadoOuSemConferir(result)) {
      const raw = result.error === "book_failed" ? (result.rawError ?? "") : "";
      if (raw === "professional_service_mismatch" || raw === "professional_required") {
        logEvent("whatsapp_booking_any_config_refusal", {
          reason: raw,
          service_id: intent.serviceId,
        });
      }
      return nenhumProfissionalLivre();
    }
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
              .join(", ")}${avisoDoFuso(nextSlots[0]!, fuso)}`
          : "Não há horários disponíveis nas próximas 3 faixas.";

      return {
        ok: false,
        error: "booking_conflict",
        message: `Este horário não está mais disponível. ${slotsMessage}`,
        nextSlots: nextSlots,
      };
    }

    // F23 (20261124002390): telefone ambíguo com uma ficha estrangeira de mesmos
    // dígitos. O banco não agendou nem criou ficha e já passou a conversa para o
    // atendimento humano; o cliente recebe uma resposta neutra, sem saber que
    // existe outra ficha
    // o teto de horários do número (3436) também já passou a conversa para a equipe
    if (
      result.error === "book_failed" &&
      (result.rawError === "telefone_ambiguo" || result.rawError === "limite_do_numero")
    ) {
      logEvent("whatsapp_booking_handoff", { reason: result.rawError });
      return {
        ok: false,
        error: "handoff_to_team",
        message: MENSAGEM_ENCAMINHADO_PARA_EQUIPE,
      };
    }
    if (result.error === "book_failed" && result.rawError === "numero_bloqueado")
      return { ok: false, error: "validation_error", message: NUMERO_BLOQUEADO };
    // ambíguo, mas a conversa não ficou marcada no Atendimento (apagada, de
    // outra loja): não promete a equipe
    if (result.error === "book_failed" && result.rawError === "telefone_ambiguo_sem_conversa") {
      // o código da resposta fica handoff_to_team (status de sempre): quem chama
      // a rota é um conector externo, e um código novo de "tente de novo" não
      // tem teto provado contra a reentrega. Só o log diz a verdade: nada foi
      // para a equipe (F23, rodadas 5 a 8)
      logEvent("whatsapp_booking_sem_encaminhamento", { reason: "telefone_ambiguo_sem_conversa" });
      return { ok: false, error: "handoff_to_team", message: MENSAGEM_TENTE_DE_NOVO };
    }

    // falha ao conferir a agenda (banco) ou sem resposta da RPC (erro do
    // Postgres/rede, resposta vazia) é temporária, não conflito de horário
    if (
      ("temporario" in result && result.temporario) ||
      result.rawError === "check_failed" ||
      result.rawError === "idempotency_check_failed"
    )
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
    professional_id: profissionalReservado ?? result.professionalId,
    service_id: intent.serviceId,
    starts_at: startsAt,
    request_id: ctx.requestId,
  });

  return {
    ok: true,
    appointmentId: result.appointmentId,
    message: `Agendamento confirmado para ${formatDateTimeLocal(startsAt, fuso)}${avisoDoFuso(startsAt, fuso)}.`,
  };
}

// ─── Repetição do pedido ──────────────────────────────────────────────────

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
  signal?: AbortSignal,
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
  // Paginação por deslocamento sobre created_at DESC: um evento novo da mesma
  // conversa entra no TOPO e empurra as páginas seguintes uma posição — a pior
  // consequência é reler uma linha (idempotente), nunca pular uma. Linhas deste
  // histórico não são apagadas pelo app.
  for (let desde = 0; ; desde += LOTE_HISTORICO) {
    const { data: historico, error } = await comSinalDaConsulta(
      supabaseAdmin
        .from("domain_events")
        .select("aggregate_id")
        .eq("tenant_id", intent.shopId)
        .eq("event_type", "WHATSAPP_BOOKING_CREATED")
        .eq("payload->>conversation_id", intent.conversationId)
        .eq("payload->>service_id", intent.serviceId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(desde, desde + LOTE_HISTORICO - 1),
      signal,
    );
    if (error) {
      logEvent("whatsapp_booking_durable_check_failed", { error: error.message });
      return "erro";
    }
    const ids = ((historico ?? []) as Array<{ aggregate_id: string }>).map((h) => h.aggregate_id);
    if (ids.length === 0) return null;
    const { data: reservas, error: erroAg } = await comSinalDaConsulta(
      supabaseAdmin
        .from("appointments")
        .select("id, status, starts_at, professional_id")
        .in("id", ids)
        .eq("shop_id", intent.shopId),
      signal,
    );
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
      if (liberaHorario(ag.status)) continue;
      if (new Date(ag.starts_at).getTime() !== inicio.getTime()) continue;
      // profissional específico: só a reserva com ele é repetição deste pedido
      if (intent.professionalId !== "any" && ag.professional_id !== intent.professionalId) continue;
      return ag.id;
    }
    if (ids.length < LOTE_HISTORICO) return null;
  }
}

/** shops.timezone válido, ou "erro" (falha de leitura, vazio ou fuso inexistente). */
async function fusoDaLoja(shopId: string, signal?: AbortSignal): Promise<string | "erro"> {
  const consulta = supabaseAdmin.from("shops").select("timezone").eq("id", shopId);
  const { data, error } = await (signal
    ? consulta.abortSignal(signal).maybeSingle()
    : consulta.maybeSingle());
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

/** Aplica o sinal de corte à consulta/gravação do supabase-js, quando houver. */
function comSinalDaConsulta<T>(consulta: T, signal?: AbortSignal): T {
  if (!signal) return consulta;
  return (consulta as unknown as { abortSignal: (s: AbortSignal) => T }).abortSignal(signal);
}

function falhaAoConferir(): WhatsAppBookingResult {
  return {
    ok: false,
    error: "internal_error",
    message: "Não conseguimos conferir seu pedido agora. Tente de novo em instantes.",
  };
}

/**
 * Repetição de uma reserva ATIVA desta conversa: confirma de novo, sem reservar
 * nem emitir nada. Quem chama já conferiu que a reserva está viva nesta loja:
 * pelo histórico durável (reservaDaConversa pula cancelada/falta e reserva de
 * outra loja, conversa, serviço, horário ou profissional). A confirmação vale para o
 * instante dessa leitura — um cancelamento logo depois é um evento posterior,
 * como o seria depois da resposta da própria RPC. Não há marcador a repor: a RPC
 * book_appointment_whatsapp o grava na MESMA transação da reserva (001450).
 */
function confirmarRepeticao(
  appointmentId: string,
  intent: WhatsAppBookingIntent,
  ctx: { correlationId: string; requestId: string },
): WhatsAppBookingResult {
  logEvent("whatsapp_booking_replay", {
    appointment_id: appointmentId,
    conversation_id: intent.conversationId,
    request_id: ctx.requestId,
  });
  return {
    ok: true,
    appointmentId,
    message: "Seu agendamento para esse horário já está registrado.",
  };
}

// ─── Helper: Find Available Professional ──────────────────────────────────

/**
 * Find any available professional for a given service and time slot.
 */
async function profissionaisDoServico(
  shopId: string,
  serviceId: string,
  depoisDe: string | null,
  signal?: AbortSignal,
): Promise<Array<{ id: string; duracaoMin: number | null }> | "erro"> {
  let consulta = supabaseAdmin
    .from("professional_services")
    // só profissionais ATIVOS: vínculo de serviço de profissional desativado
    // continua na tabela e faria a reserva falhar sem tentar os demais
    .select("professional_id, duration_minutes, professionals!inner(active)")
    // só profissionais desta loja (a tabela guarda shop_id)
    .eq("shop_id", shopId)
    .eq("service_id", serviceId)
    .eq("professionals.active", true);
  // cursor: só os depois do último lido
  if (depoisDe) consulta = consulta.gt("professional_id", depoisDe);
  if (signal) consulta = consulta.abortSignal(signal);
  const { data: professionals, error: erroProfissionais } = await consulta
    // ordem estável e auditável das tentativas
    .order("professional_id", { ascending: true })
    // uma página por vez: leitura sempre limitada
    .limit(PAGINA_PROFISSIONAIS);

  // erro de leitura não é "ninguém livre": quem chama pede nova tentativa
  if (erroProfissionais) {
    logEvent("whatsapp_booking_professionals_read_failed", { error: erroProfissionais.message });
    return "erro";
  }
  return (professionals ?? []).map((p) => ({
    id: p.professional_id,
    duracaoMin: p.duration_minutes,
  }));
}

/** Teto de profissionais tentados num pedido com "qualquer profissional". */
/**
 * Prazos do pedido (substituíveis nos testes): tentativas em até prazoQualquerMs
 * desde a entrada; resposta garantida em até totalMs (folga para confirmar).
 */
export const limites = {
  prazoQualquerMs: 20_000,
  totalMs: 25_000,
  conferenciaMs: 3_000,
  intervaloConferenciaMs: 500,
};

const PRAZO_ESGOTADO = "deadline_exceeded";

function restante(inicio: number): number {
  return limites.prazoQualquerMs - (relogio.agora() - inicio);
}

/**
 * Executa `fn` com prazo: ao esgotar, aborta o sinal (cancela fetch/consultas
 * que o respeitam) e resolve com `aoEsgotar()` mesmo que `fn` não volte.
 */
async function comPrazo<T, E>(
  fn: (signal: AbortSignal) => Promise<T>,
  ms: number,
  aoEsgotar: () => E,
  pai?: AbortSignal,
): Promise<T | E> {
  if (ms <= 0 || pai?.aborted) return aoEsgotar();
  const controle = new AbortController();
  // o corte de quem está acima (prazo total) também cancela esta operação
  const aoAbortarPai = () => controle.abort();
  pai?.addEventListener("abort", aoAbortarPai, { once: true });
  let relogioDoPrazo: ReturnType<typeof setTimeout> | undefined;
  // o resultado do esgotamento é calculado UMA vez (o log do corte não duplica)
  let esgotado: { valor: E } | undefined;
  const resultadoEsgotado = (): E => (esgotado ??= { valor: aoEsgotar() }).valor;
  const prazo = new Promise<E>((resolve) => {
    // o timer só aborta; o ouvinte do abort resolve (timer e corte do pai)
    relogioDoPrazo = setTimeout(() => controle.abort(), ms);
    controle.signal.addEventListener("abort", () => resolve(resultadoEsgotado()), { once: true });
  });
  let trabalho: Promise<T> = Promise.resolve() as unknown as Promise<T>;
  try {
    trabalho = fn(controle.signal);
    // depois do corte, o que o trabalho abandonado devolver (sucesso ou falha)
    // não vale: a resposta é a do esgotamento (ex.: a conferência final)
    return await Promise.race([
      trabalho.then<T | E, T | E>(
        (valor) => (controle.signal.aborted ? prazo : valor),
        (erro: unknown) => {
          if (controle.signal.aborted) return prazo;
          throw erro;
        },
      ),
      prazo,
    ]);
  } finally {
    clearTimeout(relogioDoPrazo);
    pai?.removeEventListener("abort", aoAbortarPai);
    // trabalho abandonado pelo corte: uma falha tardia vai para o log, não some
    if (controle.signal.aborted) {
      trabalho.catch((erro: unknown) => {
        // o próprio cancelamento (AbortError) é esperado; só falha real vai ao log
        if (erro instanceof Error && erro.name === "AbortError") return;
        logEvent("whatsapp_booking_late_failure", {
          error: erro instanceof Error ? erro.message : String(erro),
        });
      });
    }
  }
}

/** Relógio das tentativas (substituível nos testes). */
export const relogio = { agora: (): number => performance.now() };

/** Profissionais lidos por página no "qualquer profissional" (leitura limitada). */
const PAGINA_PROFISSIONAIS = 50;

/**
 * Resultado que, no "qualquer profissional", passa ao próximo: ocupado na
 * agenda (slot_taken), bloqueio de agenda, Google ocupado (pela guarda ou pela
 * própria RPC, que devolve professional_busy_google_calendar), agenda sem
 * conferência (check_failed) e recusas da validação que dependem do
 * profissional (inativo ou sem o serviço). Fora do expediente da LOJA vale
 * para todos e encerra a busca.
 */
const RECUSA_DO_PROFISSIONAL = new Set([
  "check_failed",
  "professional_busy_google_calendar",
  "professional_required",
  "professional_service_mismatch",
]);

/**
 * Recusa que vale para TODOS os profissionais (da loja ou do próprio pedido),
 * códigos de dz23_validate_public_booking e das RPCs de reserva. Lista
 * positiva: código novo/desconhecido NÃO é tratado como recusa da loja.
 */
const RECUSA_DA_LOJA = new Set([
  "outside_business_hours",
  "shop_not_ready_for_booking",
  "shop_timezone_invalid",
  "service_not_found",
  "duration_mismatch",
  "invalid_window",
  "guest_name_invalid",
  "guest_phone_invalid",
  "conversation_id_required",
  // F23 (20261124002390): telefone ambíguo com ficha estrangeira; vale para
  // todo profissional (nenhum agenda)
  "telefone_ambiguo",
  "telefone_ambiguo_sem_conversa",
  "limite_do_numero",
  "numero_bloqueado",
]);

function ocupadoOuSemConferir(r: BookingResult): boolean {
  if (r.ok) return false;
  if (r.error === "slot_taken" || r.error === "google_busy" || r.error === "blocked") return true;
  return r.error === "book_failed" && RECUSA_DO_PROFISSIONAL.has(r.rawError ?? "");
}

function nenhumProfissionalLivre(): WhatsAppBookingResult {
  metricCounter(METRICS.WHATSAPP_BOOKING_CONFLICTS, 1);
  return {
    ok: false,
    error: "no_professional_available",
    message: "Nenhum profissional disponível neste horário. Tente outro horário.",
  };
}
