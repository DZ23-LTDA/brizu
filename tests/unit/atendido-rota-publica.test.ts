/**
 * R61, fatia 2 (migração 20261124003165): a rota pública leva o nome de quem
 * será atendido à RPC book_appointment_guest_com_reserva como _atendido_nome,
 * por COMPORTAMENTO (o POST real, com o Supabase simulado só na fronteira). Sem o
 * campo, a RPC recebe undefined (o pedido de sempre); nome grande demais nem
 * chega à RPC; a recusa do banco (atendido_nome_invalid) vira erro de validação.
 * Fatia 2: a versão da confirmação vai como _declaracao_versao; sem ela o banco
 * recusa (DECLARACAO_OBRIGATORIA) e, com versão que não vale mais, a resposta leva
 * o texto vigente (DECLARACAO_DESATUALIZADA).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Context = { request: Request };
const CONTA_A = "11111111-1111-4111-8111-111111111111";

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
const { DECLARACAO_DO_RESPONSAVEL } = await import("@/lib/atendimento/declaracao-do-responsavel");

function recusa(erro: string) {
  mocks.rpc.mockResolvedValue({
    data: [{ ok: false, appointment_id: null, client_id: null, error: erro }],
    error: null,
  });
}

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
    "Idempotency-Key": "qa-atendido-1",
  });
  if (bearer !== null) headers.set("Authorization", `Bearer ${bearer}`);
  return new Request("https://example.invalid/api/public/booking", {
    method: "POST",
    headers,
    body: JSON.stringify({ ...corpo, ...extra }),
  });
}

function argumentosEnviados(): Record<string, unknown> {
  const chamadas = (mocks.rpc.mock.calls as Array<[string, Record<string, unknown>]>).filter(
    ([nome]) => nome === "book_appointment_guest_com_reserva",
  );
  expect(chamadas).toHaveLength(1);
  return chamadas[0][1];
}

describe("R61: o nome de quem será atendido chega à RPC (rota pública)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    vi.clearAllMocks();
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
    mocks.getUser.mockImplementation(async (token: string) =>
      token === "token-da-a"
        ? { data: { user: { id: CONTA_A } }, error: null }
        : { data: { user: null }, error: { status: 401, message: "invalid" } },
    );
    mocks.rpc.mockResolvedValue({
      data: [{ ok: true, appointment_id: "qa-ag", client_id: "qa-ficha", error: null }],
      error: null,
    });
  });

  it("com o nome: a RPC recebe _atendido_nome, e a conta segue a do token", async () => {
    const r = await mocks.post({ request: pedido("token-da-a", { atendido_nome: "Pedro" }) });
    expect(r.status).toBe(201);
    const args = argumentosEnviados();
    expect(args._atendido_nome).toBe("Pedro");
    expect(args._auth_user_id).toBe(CONTA_A);
    expect(args._guest_name).toBe("Cliente QA");
  });

  it("sem o nome: a RPC recebe undefined (o pedido de sempre)", async () => {
    const r = await mocks.post({ request: pedido(null) });
    expect(r.status).toBe(201);
    expect(argumentosEnviados()._atendido_nome).toBeUndefined();
  });

  it("nome grande demais: 400 sem chamar a RPC", async () => {
    const r = await mocks.post({ request: pedido(null, { atendido_nome: "a".repeat(121) }) });
    expect(r.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalledWith(
      "book_appointment_guest_com_reserva",
      expect.anything(),
    );
  });

  it("o banco recusa o nome: erro de validação, não erro do servidor", async () => {
    mocks.rpc.mockResolvedValue({
      data: [{ ok: false, appointment_id: null, client_id: null, error: "atendido_nome_invalid" }],
      error: null,
    });
    const r = await mocks.post({ request: pedido(null, { atendido_nome: "Pedro 2" }) });
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ ok: false, code: "VALIDATION_ERROR" });
  });

  it("a versão da confirmação chega à RPC; sem ela, undefined", async () => {
    await mocks.post({
      request: pedido(null, { atendido_nome: "Pedro", declaracao_versao: "r61-v1" }),
    });
    expect(argumentosEnviados()._declaracao_versao).toBe("r61-v1");
    vi.clearAllMocks();
    mocks.checkRateLimit.mockResolvedValue({ allowed: true });
    mocks.rpc.mockResolvedValue({
      data: [{ ok: true, appointment_id: "qa-ag", client_id: "qa-ficha", error: null }],
      error: null,
    });
    await mocks.post({ request: pedido(null, { atendido_nome: "Pedro" }) });
    expect(argumentosEnviados()._declaracao_versao).toBeUndefined();
  });

  it("versão grande demais: 400 sem chamar a RPC", async () => {
    const r = await mocks.post({
      request: pedido(null, { atendido_nome: "Pedro", declaracao_versao: "v".repeat(41) }),
    });
    expect(r.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalledWith(
      "book_appointment_guest_com_reserva",
      expect.anything(),
    );
  });

  it("o banco recusa sem a confirmação: DECLARACAO_OBRIGATORIA, sem texto", async () => {
    recusa("declaracao_obrigatoria");
    const r = await mocks.post({ request: pedido(null, { atendido_nome: "Pedro" }) });
    expect(r.status).toBe(400);
    const corpoResposta = (await r.json()) as Record<string, unknown>;
    expect(corpoResposta).toMatchObject({ ok: false, code: "DECLARACAO_OBRIGATORIA" });
    expect(corpoResposta).not.toHaveProperty("declaracao");
  });

  it("versão que não vale mais: DECLARACAO_DESATUALIZADA com o texto vigente", async () => {
    recusa("declaracao_desatualizada");
    const r = await mocks.post({
      request: pedido(null, { atendido_nome: "Pedro", declaracao_versao: "r61-v0" }),
    });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({
      ok: false,
      code: "DECLARACAO_DESATUALIZADA",
      declaracao: DECLARACAO_DO_RESPONSAVEL,
    });
  });
});
