/**
 * 20261124002330 (agendado_por): a conta que agenda sai SÓ do token validado
 * pela rota pública, por COMPORTAMENTO (o POST real, com o Supabase simulado só
 * na fronteira). A RPC book_appointment_guest_com_reserva grava essa conta em
 * appointments.agendado_por, e é ela que passa a ver o agendamento no /app.
 *
 * Dois tokens distintos levam cada um a sua conta; token inválido ou ausente
 * vira "sem login" (agendado_por NULL); nada no corpo substitui a conta do
 * token; serviço de login fora não grava nada (503, tentar de novo).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Context = { request: Request };
const CONTA_A = "11111111-1111-4111-8111-111111111111";
const CONTA_B = "22222222-2222-4222-8222-222222222222";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  getUser: vi.fn(),
  checkRateLimit: vi.fn(),
  post: async (_context: Context): Promise<Response> => {
    throw new Error("rota de agendamento não registrada");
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
  supabaseAdmin: { rpc: mocks.rpc, from: mocks.from, auth: { getUser: mocks.getUser } },
}));

await import("@/routes/api/public/booking");

const corpo = {
  shop_id: "00000000-0000-4000-8000-000000000001",
  professional_id: "00000000-0000-4000-8000-000000000002",
  service_id: "00000000-0000-4000-8000-000000000003",
  starts_at: "2030-01-02T12:00:00Z",
  ends_at: "2030-01-02T13:00:00Z",
  guest: { name: "Cliente QA", phone: "00000000000" },
};

function pedido(bearer: string | null, extra: Record<string, unknown> = {}) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": "qa-agendado-por-1",
  });
  if (bearer !== null) headers.set("Authorization", `Bearer ${bearer}`);
  return new Request("https://example.invalid/api/public/booking", {
    method: "POST",
    headers,
    body: JSON.stringify({ ...corpo, ...extra }),
  });
}

function contaEnviada(): unknown {
  const chamadas = (mocks.rpc.mock.calls as Array<[string, Record<string, unknown>]>).filter(
    ([nome]) => nome === "book_appointment_guest_com_reserva",
  );
  expect(chamadas).toHaveLength(1);
  return chamadas[0][1]._auth_user_id;
}

describe("agendado_por: a conta vem só do token validado (rota pública)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    // a rota lê a flag a cada pedido; afterEach devolve o ambiente
    vi.stubEnv("TURNSTILE_DESLIGADO", "1");
    mocks.checkRateLimit.mockResolvedValue({ allowed: true });
    mocks.from.mockImplementation(() => {
      const chain = {
        select: vi.fn(() => chain),
        eq: vi.fn(() => chain),
        maybeSingle: vi.fn(async () => ({ data: { business_type: "barbearia" }, error: null })),
      };
      return chain;
    });
    mocks.getUser.mockImplementation(async (token: string) => {
      if (token === "token-da-a") return { data: { user: { id: CONTA_A } }, error: null };
      if (token === "token-da-b") return { data: { user: { id: CONTA_B } }, error: null };
      return { data: { user: null }, error: { status: 401, message: "invalid" } };
    });
    mocks.rpc.mockResolvedValue({
      data: [{ ok: true, appointment_id: "qa-ag", client_id: "qa-ficha", error: null }],
      error: null,
    });
  });

  it("dois tokens distintos: cada um leva a própria conta à RPC", async () => {
    expect((await mocks.post({ request: pedido("token-da-a") })).status).toBe(201);
    expect(contaEnviada()).toBe(CONTA_A);
    expect(mocks.getUser).toHaveBeenCalledWith("token-da-a");

    vi.clearAllMocks();
    mocks.rpc.mockResolvedValue({
      data: [{ ok: true, appointment_id: "qa-ag-2", client_id: "qa-ficha", error: null }],
      error: null,
    });
    expect((await mocks.post({ request: pedido("token-da-b") })).status).toBe(201);
    expect(contaEnviada()).toBe(CONTA_B);
  });

  it("o corpo não substitui a conta do token (campos a mais são ignorados)", async () => {
    const r = await mocks.post({
      request: pedido("token-da-a", {
        _auth_user_id: CONTA_B,
        auth_user_id: CONTA_B,
        agendado_por: CONTA_B,
      }),
    });
    expect(r.status).toBe(201);
    expect(contaEnviada()).toBe(CONTA_A);
  });

  it("sem login e com corpo dizendo uma conta: a RPC recebe conta nenhuma", async () => {
    const r = await mocks.post({ request: pedido(null, { _auth_user_id: CONTA_B }) });
    expect(r.status).toBe(201);
    expect(mocks.getUser).not.toHaveBeenCalled();
    expect(contaEnviada()).toBeUndefined();
  });

  it("token inválido vira sem login (agendado_por NULL), sem erro para o visitante", async () => {
    const r = await mocks.post({ request: pedido("token-adulterado") });
    expect(r.status).toBe(201);
    expect(contaEnviada()).toBeUndefined();
  });

  it("logada: o banco recebe o nome digitado, com a conta e a sessão do token (3497); sem login, não", async () => {
    const token = `x.${btoa(JSON.stringify({ session_id: "sessao-a" }))}.y`;
    mocks.getUser.mockResolvedValue({ data: { user: { id: CONTA_A } }, error: null });
    const nome = () =>
      (mocks.rpc.mock.calls as Array<[string, Record<string, unknown>]>).filter(
        ([rotina]) => rotina === "brizu_nome_neste_horario",
      );
    expect((await mocks.post({ request: pedido(token) })).status).toBe(201);
    expect(nome()).toHaveLength(1);
    expect(nome()[0]![1]).toMatchObject({
      _appointment_id: "qa-ag",
      _user_id: CONTA_A,
      _sessao: "sessao-a",
    });
    vi.clearAllMocks();
    expect((await mocks.post({ request: pedido(null) })).status).toBe(201);
    expect(nome()).toHaveLength(0);
  });

  it("serviço de login fora: 503 para tentar de novo, sem gravar agendamento", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: { status: 500 } });
    const r = await mocks.post({ request: pedido("token-da-a") });
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ ok: false, code: "TRY_AGAIN" });
    expect(mocks.rpc).not.toHaveBeenCalledWith(
      "book_appointment_guest_com_reserva",
      expect.anything(),
    );
  });
});
