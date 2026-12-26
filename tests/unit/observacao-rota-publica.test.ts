/**
 * O que o cliente escreveu ao agendar (003405): a rota grava pela porta própria,
 * com a conta do token e a chave do pedido; falha não desfaz o agendamento.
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
    "Idempotency-Key": "qa-observacao-1",
  });
  if (bearer !== null) headers.set("Authorization", `Bearer ${bearer}`);
  return new Request("https://example.invalid/api/public/booking", {
    method: "POST",
    headers,
    body: JSON.stringify({ ...corpo, ...extra }),
  });
}

const GRAVAR = "brizu_gravar_observacao_do_cliente";
const gravacoes = () =>
  (mocks.rpc.mock.calls as Array<[string, Record<string, unknown>]>).filter(([n]) => n === GRAVAR);

/** A reserva responde bem; `gravou` é a resposta da porta da observação. */
function responder(gravou: { data: unknown; error: unknown }) {
  mocks.rpc.mockImplementation(async (nome: string) =>
    nome === GRAVAR
      ? gravou
      : {
          data: [{ ok: true, appointment_id: "qa-ag", client_id: "qa-ficha", error: null }],
          error: null,
        },
  );
}

describe("observação do cliente na rota pública (003405)", () => {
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
    responder({ data: true, error: null });
  });

  it("grava com a conta do token e a chave do pedido", async () => {
    const resposta = await mocks.post({
      request: pedido("token-da-a", { observacao: "  prefiro tesoura  " }),
    });
    expect(resposta.status).toBe(201);
    expect(gravacoes()).toEqual([
      [
        GRAVAR,
        {
          _appointment_id: "qa-ag",
          _texto: "prefiro tesoura",
          _user_id: CONTA_A,
          _chave: "qa-observacao-1",
        },
      ],
    ]);
    expect(await resposta.json()).not.toHaveProperty("observacao_sem_confirmacao");
  });

  it.each([[undefined], [""], ["   "]])("sem texto (%j): nada é gravado", async (observacao) => {
    const resposta = await mocks.post({ request: pedido(null, { observacao }) });
    expect(resposta.status).toBe(201);
    expect(gravacoes()).toHaveLength(0);
  });

  it.each([
    ["o banco falha", { data: null, error: { code: "XX000" } }],
    ["o banco recusa", { data: false, error: null }],
  ])("%s: o horário fica marcado e a resposta avisa", async (_caso, gravou) => {
    responder(gravou);
    const resposta = await mocks.post({ request: pedido(null, { observacao: "alergia" }) });
    expect(resposta.status).toBe(201);
    expect(await resposta.json()).toMatchObject({ ok: true, observacao_sem_confirmacao: true });
  });

  it("a chamada nem chega ao banco (rede): o horário fica marcado e a resposta avisa", async () => {
    mocks.rpc.mockImplementation(async (nome: string) => {
      if (nome === GRAVAR) throw new TypeError("fetch failed");
      return {
        data: [{ ok: true, appointment_id: "qa-ag", client_id: "qa-ficha", error: null }],
        error: null,
      };
    });
    const resposta = await mocks.post({ request: pedido(null, { observacao: "alergia" }) });
    expect(resposta.status).toBe(201);
    expect(await resposta.json()).toMatchObject({ ok: true, observacao_sem_confirmacao: true });
  });

  it("a resposta da primeira tentativa se perde: a segunda confere e não há aviso", async () => {
    let tentativas = 0;
    mocks.rpc.mockImplementation(async (nome: string) => {
      if (nome !== GRAVAR)
        return {
          data: [{ ok: true, appointment_id: "qa-ag", client_id: "qa-ficha", error: null }],
          error: null,
        };
      if (++tentativas === 1) throw new TypeError("fetch failed");
      return { data: true, error: null };
    });
    const resposta = await mocks.post({ request: pedido(null, { observacao: "alergia" }) });
    expect(tentativas).toBe(2);
    expect(await resposta.json()).not.toHaveProperty("observacao_sem_confirmacao");
  });

  it("texto acima de 280: 400 sem reservar", async () => {
    const resposta = await mocks.post({
      request: pedido(null, { observacao: "a".repeat(281) }),
    });
    expect(resposta.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
