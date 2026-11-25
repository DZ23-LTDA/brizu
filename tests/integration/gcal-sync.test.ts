import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import {
  upsertEventForAppointment,
  deleteEventForAppointment,
} from "../../src/lib/google-calendar.server";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";
import { supabaseAdmin } from "../../src/integrations/supabase/client.server";
import {
  iniciarEnvioGoogle,
  terminarEnvioGoogle,
} from "../../src/lib/quest/google-calendar-api.server";

vi.mock("../../src/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: vi.fn(),
    // gravação atômica do ID do evento (brizu_gravar_evento_google)
    rpc: vi.fn(),
  },
}));

vi.mock("../../src/lib/quest/google-calendar-api.server", () => ({
  getCalendarTokenRow: vi.fn().mockResolvedValue({ calendar_id: "primary" }),
  getValidAccessToken: vi.fn().mockResolvedValue("valid-token"),
  // registro do envio (a desconexão espera os envios registrados)
  iniciarEnvioGoogle: vi.fn().mockResolvedValue("envio-1"),
  terminarEnvioGoogle: vi.fn().mockResolvedValue(undefined),
}));

describe("Google Calendar Appointment Sync", () => {
  // Encadeamento do PostgREST reduzido ao que estes testes exercitam.
  let mockSupabase: Record<string, Mock>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
    mockSupabase = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: { id: "saved" }, error: null }),
      update: vi.fn().mockReturnThis(),
    };
    vi.mocked(supabaseAdmin.rpc).mockResolvedValue({ data: "ok", error: null } as never);
    vi.mocked(iniciarEnvioGoogle).mockResolvedValue("envio-1");
    // `never` satisfaz a assinatura real do builder sem recorrer a `any`.
    // A conferência "ainda conectado?" (antes de escrever na Agenda) lê a
    // conexão; aqui ela está CONNECTED. As demais tabelas usam a fila acima.
    const conexao = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: { professional_id: "prof" }, error: null }),
    };
    vi.mocked(supabaseAdmin.from).mockImplementation(
      (tabela: string) =>
        (tabela === "professional_calendar_tokens" ? conexao : mockSupabase) as never,
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("clicou em Desconectar depois de obter o token: não escreve na Agenda", async () => {
    // a conexão já está DISCONNECTING: o banco recusa registrar o envio
    vi.mocked(iniciarEnvioGoogle).mockResolvedValue(null);
    mockSupabase.maybeSingle.mockResolvedValueOnce({
      data: {
        id: "apt-9",
        shop_id: "shop-a",
        starts_at: "2026-08-20T10:00:00Z",
        ends_at: "2026-08-20T11:00:00Z",
        professional_id: "prof-123",
        google_event_id: "evt-1",
        clients: { name: "Cliente", phone: "1" },
        services: { name: "Corte" },
      },
    });
    expect(await upsertEventForAppointment("apt-9")).toEqual({
      ok: false,
      reason: "desconectando",
    });
    mockSupabase.maybeSingle.mockResolvedValueOnce({
      data: {
        id: "apt-9",
        shop_id: "shop-a",
        professional_id: "prof-123",
        google_event_id: "evt-1",
      },
    });
    expect(await deleteEventForAppointment("apt-9")).toEqual({
      ok: false,
      reason: "desconectando",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("conexão mudou durante a criação: apaga o evento da conta antiga, não guarda o ID e a fila tenta de novo", async () => {
    // a gravação atômica confere a conexão e responde que ela mudou
    vi.mocked(supabaseAdmin.rpc).mockResolvedValue({ data: "mudou", error: null } as never);
    mockSupabase.maybeSingle.mockResolvedValueOnce({
      data: {
        id: "apt-7",
        shop_id: "shop-a",
        starts_at: "2026-08-20T10:00:00Z",
        ends_at: "2026-08-20T11:00:00Z",
        professional_id: "prof-123",
        google_event_id: null,
        clients: { name: "Cliente", phone: "1" },
        services: { name: "Corte" },
      },
    });
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "evt-antigo" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const erro = await upsertEventForAppointment("apt-7").catch((e: unknown) => e);
    // erro COMUM (não "incerto"): a fila volta para PENDING e tenta de novo
    expect(erro).toBeInstanceOf(Error);
    expect(erro).not.toBeInstanceOf(OutboxDeliveryUncertainError);
    const chamadas = vi
      .mocked(fetch)
      .mock.calls.map(([u, init]) => [
        String(u),
        (init as { method?: string } | undefined)?.method,
      ]);
    expect(chamadas[1]).toEqual([expect.stringContaining("/events/evt-antigo"), "DELETE"]);
    expect(mockSupabase.update).not.toHaveBeenCalled();
    // a limpeza acontece ANTES de fechar o registro do envio: a desconexão
    // espera por ela antes de revogar
    const ordemDelete = vi.mocked(fetch).mock.invocationCallOrder[1];
    const ordemFim = vi.mocked(terminarEnvioGoogle).mock.invocationCallOrder[0];
    expect(ordemDelete).toBeLessThan(ordemFim);
  });

  it("outro processo já gravou o evento deste agendamento: apaga o duplicado", async () => {
    vi.mocked(supabaseAdmin.rpc).mockResolvedValue({ data: "ja_tem", error: null } as never);
    mockSupabase.maybeSingle.mockResolvedValueOnce({
      data: {
        id: "apt-8",
        shop_id: "shop-a",
        starts_at: "2026-08-20T10:00:00Z",
        ends_at: "2026-08-20T11:00:00Z",
        professional_id: "prof-123",
        google_event_id: null,
        clients: { name: "Cliente", phone: "1" },
        services: { name: "Corte" },
      },
    });
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "evt-duplicado" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await upsertEventForAppointment("apt-8")).toMatchObject({ ok: true });
    const segunda = vi.mocked(fetch).mock.calls[1];
    expect(String(segunda[0])).toContain("/events/evt-duplicado");
    expect((segunda[1] as { method?: string }).method).toBe("DELETE");
    // apagou ANTES de fechar o registro do envio
    expect(vi.mocked(fetch).mock.invocationCallOrder[1]).toBeLessThan(
      vi.mocked(terminarEnvioGoogle).mock.invocationCallOrder[0],
    );
  });

  it("duplicado que não deu para apagar: a fila tenta de novo", async () => {
    vi.mocked(supabaseAdmin.rpc).mockResolvedValue({ data: "ja_tem", error: null } as never);
    mockSupabase.maybeSingle.mockResolvedValueOnce({
      data: {
        id: "apt-8",
        shop_id: "shop-a",
        starts_at: "2026-08-20T10:00:00Z",
        ends_at: "2026-08-20T11:00:00Z",
        professional_id: "prof-123",
        google_event_id: null,
        clients: { name: "Cliente", phone: "1" },
        services: { name: "Corte" },
      },
    });
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "evt-duplicado" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const erro = await upsertEventForAppointment("apt-8").catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(Error);
    expect(erro).not.toBeInstanceOf(OutboxDeliveryUncertainError);
  });

  it("should sync a new appointment to Google Calendar", async () => {
    const aptId = "apt-123";

    // Mock appointment data
    mockSupabase.maybeSingle.mockResolvedValueOnce({
      data: {
        id: aptId,
        shop_id: "shop-a",
        starts_at: "2026-08-20T10:00:00Z",
        ends_at: "2026-08-20T11:00:00Z",
        professional_id: "prof-123",
        google_event_id: null,
        clients: { name: "Test Client", phone: "123" },
        services: { name: "Barba" },
      },
    });

    // Mock GCal API response
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ id: "g-evt-456" }),
    } as Response);

    const result = await upsertEventForAppointment(aptId);

    expect(result.ok).toBe(true);
    expect(result.eventId).toBe("g-evt-456");
    expect(supabaseAdmin.rpc).toHaveBeenCalledWith(
      "brizu_gravar_evento_google",
      expect.objectContaining({ p_appointment: aptId, p_event_id: "g-evt-456" }),
    );
  });

  const appointment = {
    id: "apt-a",
    shop_id: "shop-a",
    professional_id: "pro-a",
    starts_at: "2026-09-30T12:00:00Z",
    ends_at: "2026-09-30T12:30:00Z",
    google_event_id: null,
    clients: null,
    services: null,
    notes: null,
  };

  it.each([
    { data: null, error: { message: "write unavailable" } },
    { data: "estranho", error: null },
  ])(
    "does not claim Google creation succeeded without a persisted receipt: %j",
    async (failure) => {
      mockSupabase.maybeSingle.mockResolvedValueOnce({ data: appointment, error: null });
      vi.mocked(supabaseAdmin.rpc).mockResolvedValue(failure as never);
      vi.mocked(fetch).mockResolvedValue(
        new Response(JSON.stringify({ id: "google-created" }), { status: 200 }),
      );
      await expect(upsertEventForAppointment("apt-a", "shop-a")).rejects.toBeInstanceOf(
        OutboxDeliveryUncertainError,
      );
      expect(fetch).toHaveBeenCalledOnce();
      expect(mockSupabase.eq).toHaveBeenCalledWith("shop_id", "shop-a");
    },
  );

  it.each([null, {}, { id: "" }])(
    "rejects a successful response without usable Google id: %j",
    async (body) => {
      mockSupabase.maybeSingle.mockResolvedValueOnce({ data: appointment, error: null });
      vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }));
      await expect(upsertEventForAppointment("apt-a", "shop-a")).rejects.toBeInstanceOf(
        OutboxDeliveryUncertainError,
      );
      expect(mockSupabase.update).not.toHaveBeenCalled();
    },
  );

  it("does not retry a transport failure whose Google creation outcome is unknown", async () => {
    mockSupabase.maybeSingle.mockResolvedValueOnce({ data: appointment, error: null });
    vi.mocked(fetch).mockRejectedValue(new Error("connection lost after send"));
    await expect(upsertEventForAppointment("apt-a", "shop-a")).rejects.toBeInstanceOf(
      OutboxDeliveryUncertainError,
    );
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("keeps deletion uncertain if clearing the Google id cannot be confirmed", async () => {
    mockSupabase.maybeSingle
      .mockResolvedValueOnce({
        data: { ...appointment, google_event_id: "google-existing" },
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: { message: "unavailable" } });
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 204 }));
    await expect(deleteEventForAppointment("apt-a", "shop-a")).rejects.toBeInstanceOf(
      OutboxDeliveryUncertainError,
    );
    expect(fetch).toHaveBeenCalledOnce();
    expect(mockSupabase.eq).toHaveBeenCalledWith("google_event_id", "google-existing");
  });

  it.each([upsertEventForAppointment, deleteEventForAppointment])(
    "does not contact Google when the scoped appointment query fails",
    async (sync) => {
      mockSupabase.maybeSingle.mockResolvedValueOnce({
        data: null,
        error: { message: "unavailable" },
      });
      await expect(sync("apt-a", "shop-a")).resolves.toEqual({
        ok: false,
        reason: "appointment_read_failed",
      });
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});
