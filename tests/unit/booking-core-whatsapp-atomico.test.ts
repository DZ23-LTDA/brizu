/**
 * Núcleo de reservas: o pedido do WhatsApp vai para book_appointment_whatsapp
 * (reserva + marcador de origem na mesma transação, migração 20261124001450);
 * os demais canais continuam na book_appointment_guest, sem mudança.
 *
 * A chave de idempotência é resolvida DENTRO da RPC, sob trava, em
 * idempotency_keys (20261124001760). O núcleo não consulta nem grava
 * idempotency_records (check_idempotency/save_idempotency) e não reserva para
 * cliente autenticado (book_appointment_admin): esses ramos não tinham chamador
 * e saíram (correção 11). Só convidado reserva.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

// Mock único do Supabase em modo estrito (correção 11): cada RPC tem handler
// próprio (RPC sem handler falharia com PGRST202) e o mock aceita
// `rpc(...).abortSignal(sinal)` como o supabase-js.
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));

const reservou = () => [{ ok: true, appointment_id: "ag-1", client_id: "cl-1", error: null }];
function montar(): void {
  estado.sb = makeSupabaseMock(
    {},
    {
      gravar: true,
      rpc: {
        book_appointment_guest: reservou,
        book_appointment_whatsapp: reservou,
      },
    },
  );
}
const chamadas = () =>
  estado.sb!.chamadasRpc as Array<{ nome: string; args: Record<string, unknown> }>;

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
  chamadas().find(
    (c) => c.nome === "book_appointment_guest" || c.nome === "book_appointment_whatsapp",
  );

describe("createBooking: reserva do WhatsApp é atômica com o marcador de origem", () => {
  beforeEach(() => {
    montar();
  });

  // o mock é estrito: uma RPC sem handler (check_idempotency, save_idempotency,
  // book_appointment_admin) falharia com PGRST202 — e a lista exata prova que
  // nenhuma delas é chamada
  it.each([
    ["web", {}, "book_appointment_guest"],
    ["whatsapp", { whatsappConversationId: "conv-1" }, "book_appointment_whatsapp"],
  ] as const)(
    "%s: só a RPC de reserva, sem consultar nem gravar o registro genérico",
    async (source, extra, rpc) => {
      const r = await createBooking({ ...base, source, ...extra });
      expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
      expect(chamadas().map((c) => c.nome)).toEqual([rpc]);
    },
  );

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
  it("WhatsApp sem conversa é recusado sem RPC alguma", async () => {
    const r = await createBooking({ ...base, source: "whatsapp" });
    expect(r).toMatchObject({ ok: false, error: "validation_error" });
    expect(chamadas()).toHaveLength(0);
  });

  it.each([
    ["web", {}],
    ["whatsapp", { whatsappConversationId: "conv-1" }],
  ] as const)("%s sem convidado é recusado, sem RPC alguma", async (source, extra) => {
    const { guest: _semConvidado, ...semGuest } = base;
    const r = await createBooking({ ...semGuest, source, ...extra });
    expect(r).toMatchObject({ ok: false, error: "validation_error" });
    expect(chamadas()).toHaveLength(0);
  });

  it("a chave vai DENTRO da RPC de reserva (mesma transação): só a RPC, sem consulta nem gravação à parte", async () => {
    await createBooking({ ...base, source: "whatsapp", whatsappConversationId: "conv-1" });
    expect(chamadas().map((c) => c.nome)).toEqual(["book_appointment_whatsapp"]);
    expect(reserva()!.args._idempotency_key).toBe("chave-1");
  });

  it("prazo estoura DURANTE a reserva: falha temporária, e o retry recebe da RPC a reserva já gravada", async () => {
    // Contrato do CLIENTE (o que este teste prova): abort em voo vira falha
    // temporária, e o retry do mesmo pedido vai à MESMA RPC com a mesma chave,
    // que devolve a reserva que o banco já gravou (resposta gravada da reserva
    // viva). A atomicidade e a regra da chave são do SQL
    // (tests/sql/whatsapp-reserva-atomica-comportamento.sql), não deste mock:
    // aqui o handler apenas simula o banco que gravou.
    const prazo = new AbortController();
    let gravada: string | null = null;
    estado.sb = makeSupabaseMock(
      {},
      {
        gravar: true,
        rpc: {
          book_appointment_whatsapp: async () => {
            if (gravada)
              return [{ ok: true, appointment_id: gravada, client_id: "cl-1", error: null }];
            gravada = "ag-1";
            prazo.abort(); // o prazo estoura com o banco já tendo gravado
            return reservou();
          },
        },
      },
    );
    const pedido = {
      ...base,
      source: "whatsapp" as const,
      whatsappConversationId: "conv-1",
    };
    const r = await createBooking({ ...pedido, signal: prazo.signal });
    expect(r).toMatchObject({ ok: false, error: "book_failed", temporario: true });

    const retry = await createBooking(pedido);
    expect(retry).toMatchObject({ ok: true, appointmentId: "ag-1" });
    // as duas tentativas foram à RPC com a MESMA chave; nada mais foi chamado
    expect(chamadas().map((c) => [c.nome, c.args._idempotency_key])).toEqual([
      ["book_appointment_whatsapp", "chave-1"],
      ["book_appointment_whatsapp", "chave-1"],
    ]);
  });

  it.each([
    ["web", {}, "book_appointment_guest"],
    ["whatsapp", { whatsappConversationId: "conv-1" }, "book_appointment_whatsapp"],
  ] as const)(
    "%s: prazo de quem chama já esgotado (sinal abortado) devolve erro tipado, sem reservar",
    async (source, extra, rpc) => {
      const prazo = new AbortController();
      prazo.abort();
      let executou = 0;
      estado.sb = makeSupabaseMock(
        {},
        {
          gravar: true,
          rpc: {
            [rpc]: () => {
              executou++;
              return reservou();
            },
          },
        },
      );
      const r = await createBooking({ ...base, source, ...extra, signal: prazo.signal });
      expect(r).toMatchObject({ ok: false, error: "book_failed" });
      expect(executou).toBe(0);
    },
  );

  it("prazo de quem chama já esgotado (sinal abortado): não reserva", async () => {
    const prazo = new AbortController();
    prazo.abort();
    let reservou_ = 0;
    estado.sb = makeSupabaseMock(
      {},
      {
        gravar: true,
        rpc: {
          book_appointment_whatsapp: () => {
            reservou_++;
            return reservou();
          },
        },
      },
    );
    const r = await createBooking({
      ...base,
      source: "whatsapp",
      whatsappConversationId: "conv-1",
      signal: prazo.signal,
    });
    expect(r).toMatchObject({ ok: false });
    // o sinal já abortado não deixa a RPC executar
    expect(reservou_).toBe(0);
  });
});
