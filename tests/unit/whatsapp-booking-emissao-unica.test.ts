import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  emitEvent: vi.fn(async () => "evento-1"),
  createBooking: vi.fn(),
  inserts: [] as Array<{ tabela: string; linha: Record<string, unknown> }>,
  historicoExistente: false,
}));

vi.mock("@/lib/realtime/event-emitter.server", () => ({ emitEvent: mocks.emitEvent }));
vi.mock("@/lib/realtime/booking-core.server", () => ({ createBooking: mocks.createBooking }));
vi.mock("@/lib/quest/booking-guard.server", () => ({ assertSlotAvailable: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (tabela: string) => {
      const leitura = {
        select: () => leitura,
        eq: () => leitura,
        limit: async () => ({
          data: mocks.historicoExistente ? [{ id: "h-1" }] : [],
          error: null,
        }),
      };
      return {
        ...leitura,
        insert: async (linha: Record<string, unknown>) => {
          mocks.inserts.push({ tabela, linha });
          return { error: null };
        },
      };
    },
  },
}));

import { executeWhatsAppBooking } from "@/lib/realtime/whatsapp-booking.server";

function amanha(): string {
  const d = new Date(Date.now() + 48 * 3600_000);
  return d.toISOString().slice(0, 10);
}

describe("agendamento pelo WhatsApp: notificações saem uma vez só", () => {
  beforeEach(() => {
    mocks.emitEvent.mockClear();
    mocks.createBooking.mockReset();
    mocks.inserts.length = 0;
    mocks.historicoExistente = false;
  });

  it("não pede Google nem push além do trigger do banco", async () => {
    mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-1" });

    const r = await executeWhatsAppBooking(
      {
        shopId: "loja-1",
        serviceId: "serv-1",
        professionalId: "prof-1",
        date: amanha(),
        time: "10:00",
        guestName: "Cliente",
        guestPhone: "+5511999999999",
        conversationId: "conv-1",
      },
      30,
    );

    expect(r.ok).toBe(true);
    // A RPC emit_domain_event grava SEMPRE realtime, google_sync e push; o
    // trigger trg_appointment_event já gravou os três para este agendamento.
    // Logo, nenhum evento de domínio pode ser emitido para o agendamento criado.
    const tipos = mocks.emitEvent.mock.calls.map(
      (c) => ((c as unknown[])[0] as { eventType: string }).eventType,
    );
    expect(tipos).not.toContain("WHATSAPP_BOOKING_CREATED");
    for (const call of mocks.emitEvent.mock.calls) {
      const o = (call as unknown[])[0] as { aggregateId: string };
      expect(o.aggregateId).not.toBe("ag-1");
    }
    // a origem WhatsApp fica no histórico, gravada direto em domain_events
    // (sem a RPC, logo sem entradas no outbox) e nunca em outbox_events
    expect(mocks.inserts).toEqual([
      {
        tabela: "domain_events",
        linha: expect.objectContaining({
          event_type: "WHATSAPP_BOOKING_CREATED",
          source: "whatsapp",
          aggregate_id: "ag-1",
        }),
      },
    ]);
  });
  it("repetição do pedido repõe o histórico que faltou e não duplica o que existe", async () => {
    const pedido = {
      shopId: "loja-1",
      serviceId: "serv-1",
      professionalId: "prof-1",
      date: amanha(),
      time: "10:00",
      guestName: "Cliente",
      guestPhone: "+5511999999999",
      conversationId: "conv-1",
    };
    mocks.createBooking.mockResolvedValue({
      ok: false,
      error: "idempotent_replay",
      replay: { appointmentId: "ag-1" },
    });
    await executeWhatsAppBooking(pedido, 30);
    expect(mocks.inserts).toHaveLength(1);
    expect(mocks.inserts[0]!.linha).toMatchObject({ aggregate_id: "ag-1", source: "whatsapp" });

    mocks.inserts.length = 0;
    mocks.historicoExistente = true;
    await executeWhatsAppBooking(pedido, 30);
    expect(mocks.inserts).toHaveLength(0);
  });
});
