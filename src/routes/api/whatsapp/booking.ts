/**
 * WhatsApp Booking API
 *
 * Endpoint for WhatsApp connector to submit booking intents.
 * Calls Core Booking service (same RPC as web/admin).
 * WHATSAPP_BOOKING_USES_CORE_API=true
 *
 * On conflict: returns next available slots (does NOT fake success).
 */

import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { logger } from "@/lib/infra/logger";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";

const Body = z.object({
  shop_id: z.string().uuid(),
  service_id: z.string().uuid(),
  professional_id: z.string().uuid().or(z.literal("any")),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^\d{2}:\d{2}$/),
  guest: z.object({
    name: z.string().min(2).max(120),
    phone: z.string().min(8).max(32),
    email: z.string().email().max(254).optional(),
  }),
  conversation_id: z.string().min(8).max(128),
  idempotency_key: z.string().min(8).max(128).optional(),
});

/** Teto do corpo do pedido (o JSON real tem poucas centenas de bytes). */
const CORPO_MAX_BYTES = 16 * 1024;

/**
 * Lê o corpo JSON dentro do prazo: no corte, CANCELA o stream (o leitor não
 * fica vivo depois da resposta, nem sob corpo lento/infinito); acima do teto
 * de tamanho, cancela e recusa.
 */
async function lerCorpoComPrazo(
  request: Request,
  ms: number,
): Promise<{ valor: unknown } | { invalido: true } | { prazo: true }> {
  const leitor = request.body?.getReader();
  if (!leitor) return { invalido: true };
  let esgotou = false;
  const relogioDoCorpo = setTimeout(() => {
    esgotou = true;
    leitor.cancel("prazo do pedido").catch(() => {});
  }, ms);
  const partes: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await leitor.read();
      if (esgotou) return { prazo: true };
      if (done) break;
      total += value.byteLength;
      if (total > CORPO_MAX_BYTES) {
        await leitor.cancel("corpo grande demais").catch(() => {});
        return { invalido: true };
      }
      partes.push(value);
    }
  } catch {
    return esgotou ? { prazo: true } : { invalido: true };
  } finally {
    clearTimeout(relogioDoCorpo);
  }
  try {
    const bytes = new Uint8Array(total);
    let pos = 0;
    for (const p of partes) {
      bytes.set(p, pos);
      pos += p.byteLength;
    }
    return { valor: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { invalido: true };
  }
}

export const Route = createFileRoute("/api/whatsapp/booking")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        // Prazo total do agendamento conta da PRIMEIRA linha do handler (inclui
        // autenticação, leitura do corpo e imports). Mesmo relógio monotônico do
        // fluxo (relogio.agora = performance.now).
        const inicio = performance.now();
        const json = () => ({ "Content-Type": "application/json" });
        const temporario = () =>
          new Response(JSON.stringify({ ok: false, error: "TEMPORARILY_UNAVAILABLE" }), {
            status: 503,
            headers: json(),
          });

        // FAIL-CLOSED. A versão anterior era `if (expectedSecret && ...)`: sem a
        // variável definida, a checagem inteira sumia e a rota virava criação de
        // agendamento ANÔNIMA, escrevendo com `supabaseAdmin` — que atravessa a
        // RLS. Provado no ensaio, sem credencial nenhuma:
        //
        //   POST /api/whatsapp/booking  -> 201 {"ok":true,"appointment_id":...}
        //   3 agendamentos criados por anônimo na agenda de uma loja real
        //
        // E o `.env.example` prometia o contrário: "Ausente → 401". Agora é o
        // que está escrito lá.
        // Comparação em tempo constante no auxiliar único: `!==` vaza o tamanho do
        // prefixo comum e deixa descobrir o segredo caractere a caractere.
        const conferido = conferirSegredoDoPedido(
          request,
          "x-whatsapp-secret",
          lerAmbiente("WHATSAPP_WEBHOOK_SECRET"),
          { aparar: true },
        );
        if (conferido === "sem_segredo") {
          logger.error("[whatsapp/booking] WHATSAPP_WEBHOOK_SECRET ausente — recusando");
          return new Response(JSON.stringify({ ok: false, error: "not_configured" }), {
            status: 503,
            headers: json(),
          });
        }
        if (conferido !== "ok") {
          return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
            status: 401,
            headers: json(),
          });
        }

        const { lerValorDoServico } = await import("@/lib/agenda/valor-do-servico.server");
        const { executeWhatsAppBooking, limites } =
          await import("@/lib/realtime/whatsapp-booking.server");
        const { erroTransitorio } = await import("@/lib/booking-rpc-result");

        // o corpo também é lido dentro do prazo total: um corpo lento ou
        // incompleto não prende o handler (503 quando o orçamento acaba)
        const restanteNoCorpo = limites.totalMs - (performance.now() - inicio);
        if (restanteNoCorpo <= 0) return temporario();
        // sub-orçamento: o corpo (centenas de bytes) não pode gastar o prazo todo
        const lido = await lerCorpoComPrazo(request, Math.min(5_000, restanteNoCorpo));
        if ("prazo" in lido) return temporario();

        let body: z.infer<typeof Body>;
        try {
          if ("invalido" in lido) throw new Error("json");
          body = Body.parse(lido.valor);
        } catch {
          return new Response(JSON.stringify({ ok: false, error: "VALIDATION_ERROR" }), {
            status: 400,
            headers: json(),
          });
        }

        // a leitura da duração do serviço gasta do mesmo orçamento: só o que
        // resta dele (até 5 s); sem orçamento, nem começa
        const restanteNaLeitura = limites.totalMs - (performance.now() - inicio);
        if (restanteNaLeitura <= 0) return temporario();
        const sinalServico = AbortSignal.timeout(Math.min(5_000, restanteNaLeitura));
        const valor = await lerValorDoServico(
          {
            shopId: body.shop_id,
            serviceId: body.service_id,
            // "qualquer": a reserva usa a duração de cada candidato
            professionalId: body.professional_id === "any" ? null : body.professional_id,
          },
          sinalServico,
        );

        // erro do banco (tempo esgotado, rede, 5xx) não é "serviço inexistente":
        // falha temporária; só a ausência da linha é SERVICE_NOT_FOUND
        if (!valor.ok) {
          // tempo esgotado/rede/concorrência = temporário; dado ou permissão = recusa
          if (erroTransitorio(valor.code)) return temporario();
          return new Response(JSON.stringify({ ok: false, error: "SERVICE_LOOKUP_REFUSED" }), {
            status: 400,
            headers: json(),
          });
        }

        if (!valor.valor) {
          return new Response(JSON.stringify({ ok: false, error: "SERVICE_NOT_FOUND" }), {
            status: 404,
            headers: json(),
          });
        }

        // a leitura pode ter voltado depois do corte (banco que ignora o abort):
        // sem orçamento, não inicia a reserva
        if (performance.now() - inicio >= limites.totalMs) return temporario();

        const result = await executeWhatsAppBooking(
          {
            shopId: body.shop_id,
            serviceId: body.service_id,
            professionalId: body.professional_id,
            date: body.date,
            time: body.time,
            guestName: body.guest.name,
            guestPhone: body.guest.phone,
            guestEmail: body.guest.email,
            conversationId: body.conversation_id,
          },
          valor.valor.duration_minutes || 30,
          { inicio },
        );

        if (result.ok) {
          return new Response(
            JSON.stringify({
              ok: true,
              appointment_id: result.appointmentId,
              message: result.message,
            }),
            { status: 201, headers: json() },
          );
        }

        // Conflict: offer next available slots
        // conflito = 409; falha temporária (conferência, prazo, banco) = 503 para o
        // conector reenviar; o resto é recusa do pedido (400)
        const status =
          result.error === "booking_conflict" ? 409 : result.error === "internal_error" ? 503 : 400;
        return new Response(
          JSON.stringify({
            ok: false,
            error: result.error,
            message: result.message,
            ...(result.nextSlots ? { next_slots: result.nextSlots } : {}),
          }),
          { status, headers: json() },
        );
      },
    },
  },
});
