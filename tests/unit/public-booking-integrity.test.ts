import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";
import { computeShopAvailability } from "@/lib/availability.server";

type Context = { request: Request };
const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  shopMaybeSingle: vi.fn(),
  checkRateLimit: vi.fn(),
  post: async (_context: Context): Promise<Response> => {
    throw new Error("Booking route was not registered");
  },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: { server: { handlers: { POST: typeof mocks.post } } }) => {
    mocks.post = options.server.handlers.POST;
    return options;
  },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { info: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: mocks.checkRateLimit,
  getClientIp: () => "192.0.2.1",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: mocks.rpc, from: mocks.from },
}));

await import("@/routes/api/public/booking");

const body = {
  shop_id: "00000000-0000-4000-8000-000000000001",
  professional_id: "00000000-0000-4000-8000-000000000002",
  service_id: "00000000-0000-4000-8000-000000000003",
  starts_at: "2030-01-02T12:00:00Z",
  ends_at: "2030-01-02T13:00:00Z",
  guest: { name: "Cliente QA", phone: "00000000000" },
};

function request(key: string | null = "qa-booking-123", extra: Record<string, unknown> = {}) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (key !== null) headers.set("Idempotency-Key", key);
  return new Request("https://example.invalid/api/public/booking", {
    method: "POST",
    headers,
    body: JSON.stringify({ ...body, ...extra }),
  });
}

describe("Barber public booking integrity", () => {
  const ambiente = { ...process.env };
  afterEach(() => {
    process.env = { ...ambiente };
  });
  beforeEach(() => {
    vi.clearAllMocks();
    // fora do PC, sem as chaves, o "não sou robô" só fica desligado com o sinal
    // explícito; aqui os testes da integridade não envolvem o captcha
    process.env["TURNSTILE_DESLIGADO"] = "1";
    mocks.checkRateLimit.mockResolvedValue({ allowed: true });
    mocks.shopMaybeSingle.mockResolvedValue({
      data: { business_type: "barbearia" },
      error: null,
    });
    mocks.from.mockImplementation(() => {
      const chain = {
        select: vi.fn(() => chain),
        eq: vi.fn(() => chain),
        maybeSingle: mocks.shopMaybeSingle,
      };
      return chain;
    });
    mocks.rpc.mockResolvedValue({
      data: [{ ok: true, appointment_id: "qa-appointment", client_id: "qa-client", error: null }],
      error: null,
    });
  });

  it("com o 'não sou robô' ligado, pedido sem token é recusado antes de gravar", async () => {
    delete process.env["TURNSTILE_DESLIGADO"];
    process.env["NODE_ENV"] = "production";
    process.env["TURNSTILE_SECRET"] = "0x4AAAAAAA-segredo-de-teste-unitario";
    process.env["TURNSTILE_SITE_KEY"] = "0x4AAAAAAA-chave-do-site";
    const r = await mocks.post({ request: request() });
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ code: "CAPTCHA_REQUIRED" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("sem as chaves e sem o desligamento explícito: recusa (falha fechada)", async () => {
    delete process.env["TURNSTILE_DESLIGADO"];
    delete process.env["TURNSTILE_SECRET"];
    delete process.env["TURNSTILE_SITE_KEY"];
    process.env["NODE_ENV"] = "staging";
    const r = await mocks.post({ request: request() });
    expect(r.status).toBe(503);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("requires an idempotency key before any database access", async () => {
    expect((await mocks.post({ request: request(null) })).status).toBe(400);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects a non-Barber tenant before invoking the mutation", async () => {
    mocks.shopMaybeSingle.mockResolvedValue({ data: { business_type: "salao" }, error: null });
    expect((await mocks.post({ request: request() })).status).toBe(404);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each(["barbershop", "barber"])(
    "rejects non-canonical Barber business type alias %s",
    async (businessType) => {
      mocks.shopMaybeSingle.mockResolvedValue({
        data: { business_type: businessType },
        error: null,
      });
      expect((await mocks.post({ request: request() })).status).toBe(404);
      expect(mocks.rpc).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["loja inexistente", null],
    ["tipo nulo", { business_type: null }],
    ["tipo ausente", {}],
  ])("fails closed for %s", async (_caso, data) => {
    mocks.shopMaybeSingle.mockResolvedValue({ data, error: null });
    expect((await mocks.post({ request: request() })).status).toBe(404);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("preço, desconto e duração escritos por quem agenda não chegam ao banco", async () => {
    const forjado = { price: 0.01, _price: 0.01, total: 0, discount: 100, duration_minutes: 1 };
    expect((await mocks.post({ request: request(undefined, forjado) })).status).toBe(201);
    const enviados = Object.keys(mocks.rpc.mock.calls[0]![1] as object);
    expect(enviados.filter((k) => /price|total|discount|duration/.test(k))).toEqual([]);
  });

  it("accepts only the canonical persisted Barber business type", async () => {
    expect((await mocks.post({ request: request() })).status).toBe(201);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "book_appointment_guest_com_reserva",
      expect.objectContaining({ _shop_id: body.shop_id }),
    );
  });

  it("passes the stable key to the service-role RPC and returns the authoritative window", async () => {
    const response = await mocks.post({ request: request() });
    expect(response.status).toBe(201);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "book_appointment_guest_com_reserva",
      expect.objectContaining({
        _shop_id: body.shop_id,
        _professional_id: body.professional_id,
        _service_id: body.service_id,
        _idempotency_key: "qa-booking-123",
      }),
    );
    expect(await response.json()).toMatchObject({
      ok: true,
      appointment_id: "qa-appointment",
      starts_at: body.starts_at,
      ends_at: body.ends_at,
    });
  });

  it("does not expose internal database reasons", async () => {
    mocks.rpc.mockResolvedValue({
      data: [{ ok: false, appointment_id: null, client_id: null, error: "slot_taken" }],
      error: null,
    });
    const response = await mocks.post({ request: request() });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ ok: false, code: "BOOKING_CONFLICT" });
  });

  it.each(["professional_service_mismatch", "duration_mismatch"])(
    "%s: a oferta mudou com a página aberta, e o código diz isso (F1)",
    async (recusa) => {
      mocks.rpc.mockResolvedValue({
        data: [{ ok: false, appointment_id: null, client_id: null, error: recusa }],
        error: null,
      });
      const response = await mocks.post({ request: request() });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ ok: false, code: "OFFER_CHANGED" });
    },
  );

  it("takes a slot from a ready synthetic shop through the public booking route", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2030-01-01T12:00:00Z"));
      const db = makeSupabaseMock({
        shops: [{ id: body.shop_id, business_type: "barbearia", timezone: "America/Sao_Paulo" }],
        business_hours: [
          {
            shop_id: body.shop_id,
            weekday: 3,
            opens_at: "09:00",
            closes_at: "11:00",
            closed: false,
          },
        ],
        professionals: [
          {
            id: body.professional_id,
            shop_id: body.shop_id,
            name: "Profissional QA",
            active: true,
          },
        ],
        services: [{ id: body.service_id, shop_id: body.shop_id, duration_minutes: 60 }],
        professional_services: [
          {
            shop_id: body.shop_id,
            professional_id: body.professional_id,
            service_id: body.service_id,
          },
        ],
        appointments: [],
        barber_schedule_blocks: [],
        appointment_holds: [],
        calendar_busy_blocks: [],
      });
      mocks.from.mockImplementation(db.from);
      const availability = await computeShopAvailability({
        shopId: body.shop_id,
        dateISO: "2030-01-02",
        professionalId: body.professional_id,
        serviceId: body.service_id,
      });
      expect(availability.notes).toEqual([]);
      expect(availability.slots[0].professional_id).toBe(body.professional_id);
      expect(new Date(availability.slots[0].starts_at).getTime()).toBe(
        new Date(body.starts_at).getTime(),
      );
      expect(new Date(availability.slots[0].ends_at).getTime()).toBe(
        new Date(body.ends_at).getTime(),
      );

      const response = await mocks.post({ request: request() });
      expect(response.status).toBe(201);
      expect(mocks.rpc).toHaveBeenCalledWith(
        "book_appointment_guest_com_reserva",
        expect.objectContaining({
          _shop_id: body.shop_id,
          _professional_id: body.professional_id,
          _service_id: body.service_id,
          _starts_at: body.starts_at,
          _ends_at: body.ends_at,
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
