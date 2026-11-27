/**
 * Núcleo de reservas: o pedido do WhatsApp vai para book_appointment_whatsapp
 * (reserva + marcador de origem na mesma transação, migração 20261124001450);
 * os demais canais continuam na book_appointment_guest, sem mudança.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  chamadas: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  repeticao: false,
  erroIdem: false,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    // rpc do supabase-js: "thenable" com abortSignal
    rpc: vi.fn((nome: string, args: Record<string, unknown>) => {
      const promessa = responder(nome, args);
      return Object.assign(promessa, { abortSignal: () => promessa });
    }),
  },
}));

async function responder(nome: string, args: Record<string, unknown>) {
  estado.chamadas.push({ nome, args });
  if (nome === "check_idempotency") {
    if (estado.erroIdem) return { data: null, error: { message: "timeout" } };
    return estado.repeticao
      ? { data: [{ is_replay: true, response: { appointment_id: "ag-0" } }], error: null }
      : { data: [{ is_replay: false, response: null }], error: null };
  }
  if (nome === "book_appointment_guest" || nome === "book_appointment_whatsapp") {
    return {
      data: [{ ok: true, appointment_id: "ag-1", client_id: "cl-1", error: null }],
      error: null,
    };
  }
  return { data: null, error: null };
}

vi.mock("@/lib/quest/booking-guard.server", () => ({
  assertSlotAvailable: vi.fn(async () => ({ available: true })),
}));

import { createBooking } from "@/lib/realtime/booking-core.server";

const base = {
  shopId: "loja-1",
  professionalId: "prof-1",
  serviceId: "serv-1",
  startsAt: "2026-12-01T13:00:00.000Z",
  endsAt: "2026-12-01T13:45:00.000Z",
  guest: { name: "Cliente", phone: "+5511999999999" },
  idempotencyKey: "chave-1",
};

const reserva = () =>
  estado.chamadas.find(
    (c) => c.nome === "book_appointment_guest" || c.nome === "book_appointment_whatsapp",
  );

describe("createBooking: reserva do WhatsApp é atômica com o marcador de origem", () => {
  beforeEach(() => {
    estado.chamadas.length = 0;
    estado.repeticao = false;
    estado.erroIdem = false;
  });

  it("erro ao conferir a idempotência: não reserva (falha temporária)", async () => {
    estado.erroIdem = true;
    const r = await createBooking({
      ...base,
      source: "whatsapp",
      whatsappConversationId: "conv-1",
    });
    expect(r).toMatchObject({
      ok: false,
      error: "book_failed",
      rawError: "idempotency_check_failed",
    });
    expect(reserva()).toBeUndefined();
  });

  it("com a conversa do WhatsApp usa book_appointment_whatsapp com os mesmos dados + a conversa", async () => {
    const r = await createBooking({
      ...base,
      source: "whatsapp",
      whatsappConversationId: "conv-1",
      correlationId: "0b7e6f1c-2d3a-4b5c-8d9e-0f1a2b3c4d5e",
    });
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect(reserva()).toMatchObject({
      nome: "book_appointment_whatsapp",
      args: expect.objectContaining({
        _shop_id: "loja-1",
        _guest_phone: "+5511999999999",
        _idempotency_key: "chave-1",
        _conversation_id: "conv-1",
        _correlation_id: "0b7e6f1c-2d3a-4b5c-8d9e-0f1a2b3c4d5e",
      }),
    });
  });

  it("a conversa vai à RPC na forma canônica (sem espaços)", async () => {
    await createBooking({ ...base, source: "whatsapp", whatsappConversationId: " conv-1 " });
    expect(reserva()!.args._conversation_id).toBe("conv-1");
  });

  it("id de correlação fora do formato uuid vai nulo (não derruba a reserva)", async () => {
    await createBooking({
      ...base,
      source: "whatsapp",
      whatsappConversationId: "conv-1",
      correlationId: "cabecalho-qualquer",
    });
    expect(reserva()!.args._correlation_id).toBeNull();
  });

  it.each([undefined, "", "   "])(
    "origem WhatsApp sem conversa (%j) recusa e não reserva pela RPC comum",
    async (conversa) => {
      const r = await createBooking({
        ...base,
        source: "whatsapp",
        whatsappConversationId: conversa,
      });
      expect(r).toMatchObject({ ok: false, error: "validation_error" });
      expect(reserva()).toBeUndefined();
    },
  );

  it("outros canais (sem conversa) continuam na book_appointment_guest, sem os campos novos", async () => {
    await createBooking({ ...base, source: "web" });
    expect(reserva()!.nome).toBe("book_appointment_guest");
    expect(reserva()!.args).not.toHaveProperty("_conversation_id");
  });
  it("sem conversa é recusado ANTES da checagem de repetição (mesmo com repetição registrada)", async () => {
    estado.repeticao = true;
    const r = await createBooking({ ...base, source: "whatsapp" });
    expect(r).toMatchObject({ ok: false, error: "validation_error" });
    expect(estado.chamadas.map((c) => c.nome)).not.toContain("check_idempotency");
  });

  it("origem WhatsApp com cliente autenticado (sem convidado) é recusada, sem RPC alguma", async () => {
    const { guest: _semConvidado, ...semGuest } = base;
    const r = await createBooking({
      ...semGuest,
      clientId: "cliente-1",
      source: "whatsapp",
      whatsappConversationId: "conv-1",
    });
    expect(r).toMatchObject({ ok: false, error: "validation_error" });
    expect(estado.chamadas).toHaveLength(0);
  });
});
