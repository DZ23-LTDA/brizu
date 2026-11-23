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
import { logger } from "@/lib/logger";
import { timingSafeEqualStr } from "@/lib/quest/secrets.server";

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

export const Route = createFileRoute("/api/whatsapp/booking")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const json = () => ({ "Content-Type": "application/json" });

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
        const expectedSecret = process.env.WHATSAPP_WEBHOOK_SECRET?.trim();
        if (!expectedSecret) {
          logger.error("[whatsapp/booking] WHATSAPP_WEBHOOK_SECRET ausente — recusando");
          return new Response(JSON.stringify({ ok: false, error: "not_configured" }), {
            status: 503,
            headers: json(),
          });
        }
        const connectorSecret = request.headers.get("x-whatsapp-secret");
        // Comparação em tempo constante: `!==` vaza o tamanho do prefixo comum e
        // deixa um atacante descobrir o segredo caractere a caractere.
        if (!connectorSecret || !timingSafeEqualStr(connectorSecret, expectedSecret)) {
          return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
            status: 401,
            headers: json(),
          });
        }

        let body: z.infer<typeof Body>;
        try {
          body = Body.parse(await request.json());
        } catch {
          return new Response(JSON.stringify({ ok: false, error: "VALIDATION_ERROR" }), {
            status: 400,
            headers: json(),
          });
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        // Get service duration
        const { data: service, error: serviceErr } = await supabaseAdmin
          .from("services")
          .select("duration_minutes")
          .eq("id", body.service_id)
          .eq("shop_id", body.shop_id)
          .single();

        if (serviceErr || !service) {
          return new Response(JSON.stringify({ ok: false, error: "SERVICE_NOT_FOUND" }), {
            status: 404,
            headers: json(),
          });
        }

        const { executeWhatsAppBooking } = await import("@/lib/realtime/whatsapp-booking.server");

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
          service.duration_minutes ?? 30,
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
        const status = result.error === "booking_conflict" ? 409 : 400;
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
