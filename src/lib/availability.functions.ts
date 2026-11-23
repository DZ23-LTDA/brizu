// Server functions públicas para consulta de disponibilidade.
// Usadas pela página /agendar/[slug] e por qualquer cliente do app.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const BARBER_BUSINESS_TYPE = "barbearia";
const unavailable = () => ({
  slots: [],
  hoursSource: "configured" as const,
  notes: ["shop_not_available"],
});

export const getPublicAvailability = createServerFn({ method: "POST" })
  .inputValidator(
    (d: {
      shopId: string;
      dateISO: string;
      professionalId?: string | null;
      serviceId?: string | null;
      durationMinutes?: number;
    }) =>
      z
        .object({
          shopId: z.string().uuid(),
          dateISO: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          professionalId: z.string().uuid().nullable().optional(),
          serviceId: z.string().uuid().nullable().optional(),
          durationMinutes: z.number().int().min(5).max(480).optional(),
        })
        .parse(d),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ data: shop, error: shopError }, { data: ready, error: readyError }, serviceResult] =
      await Promise.all([
        supabaseAdmin
          .from("shops")
          .select("business_type, marketplace_visible, plan_status, bookings_enabled")
          .eq("id", data.shopId)
          .maybeSingle(),
        supabaseAdmin.rpc(
          "dz23_shop_ready_for_booking" as never,
          {
            _shop_id: data.shopId,
          } as never,
        ),
        data.serviceId
          ? supabaseAdmin
              .from("public_services" as never)
              .select("id, shop_id, duration_minutes")
              .eq("id", data.serviceId)
              .eq("shop_id", data.shopId)
              .maybeSingle()
          : Promise.resolve({ data: null, error: null }),
      ]);

    const businessType = shop?.business_type?.trim().toLowerCase();
    const service = serviceResult.data as {
      id: string;
      shop_id: string;
      duration_minutes: number;
    } | null;
    if (
      shopError ||
      readyError ||
      ready !== true ||
      businessType !== BARBER_BUSINESS_TYPE ||
      shop?.marketplace_visible !== true ||
      shop?.plan_status !== "active" ||
      shop?.bookings_enabled !== true ||
      serviceResult.error ||
      (data.serviceId && !service)
    ) {
      return unavailable();
    }

    if (data.professionalId && data.serviceId) {
      const { data: eligible, error: eligibleError } = await supabaseAdmin.rpc(
        "list_public_booking_professionals" as never,
        { _shop_id: data.shopId, _service_id: data.serviceId } as never,
      );
      const professionals = (eligible ?? []) as Array<{ id: string }>;
      if (
        eligibleError ||
        !professionals.some((professional) => professional.id === data.professionalId)
      ) {
        return unavailable();
      }
    }

    const { computeShopAvailability } = await import("./availability.server");
    return computeShopAvailability({
      shopId: data.shopId,
      dateISO: data.dateISO,
      professionalId: data.professionalId ?? null,
      serviceId: data.serviceId ?? null,
      durationMinutes: service?.duration_minutes,
    });
  });

/**
 * Disponibilidade para REMARCAR um agendamento existente.
 *
 * Difere da consulta pública em dois pontos, e os dois importam:
 *
 * 1. O horário atual do próprio agendamento é excluído do cálculo de ocupação.
 *    Sem isso o motor esconde justamente a faixa que o cliente já ocupa, e
 *    "adiar em 30 minutos" — o caso mais comum de remarcação — aparece como
 *    indisponível.
 * 2. Exige sessão, e só aceita agendamento que a RLS do próprio chamador
 *    enxerga. `excludeAppointmentId` remove um bloqueio da agenda; deixá-lo
 *    aberto ao público deixaria qualquer um apagar da vista alheia o horário de
 *    um UUID adivinhado. `book_appointment_safe` ainda barraria a reserva, mas
 *    a agenda exibida já teria mentido.
 */
export const getRescheduleAvailability = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { appointmentId: string; dateISO: string }) =>
    z
      .object({
        appointmentId: z.string().uuid(),
        dateISO: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: apt, error } = await context.supabase
      .from("appointments")
      .select("id, shop_id, professional_id, service_id")
      .eq("id", data.appointmentId)
      .maybeSingle();
    if (error || !apt) throw new Error("forbidden");

    const { computeShopAvailability } = await import("./availability.server");
    return computeShopAvailability({
      shopId: apt.shop_id,
      dateISO: data.dateISO,
      professionalId: apt.professional_id,
      serviceId: apt.service_id,
      excludeAppointmentId: apt.id,
    });
  });
