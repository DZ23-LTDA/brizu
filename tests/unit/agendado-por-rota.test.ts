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
  warn: vi.fn(),
  ip: "192.0.2.1",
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
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: mocks.warn },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: mocks.checkRateLimit,
  getClientIp: () => mocks.ip,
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

describe("limite de reservas por hora: por conta para quem entrou, por endereço para os outros", () => {
  const LOTADO = "public_booking:192.0.2.1";
  const reservou = () =>
    mocks.rpc.mock.calls.some(([nome]) => nome === "book_appointment_guest_com_reserva");
  // a telemetria da reserva tem chave própria, por atendimento, e só existe com o ambiente do banco presente
  const chaves = () =>
    mocks.checkRateLimit.mock.calls
      .map(([chave]) => chave)
      .filter((chave) => !String(chave).startsWith("marketplace-booking:"));
  let cheias: string[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("TURNSTILE_DESLIGADO", "1");
    cheias = [];
    mocks.checkRateLimit.mockImplementation(async (chave: string) => ({
      allowed: !cheias.includes(chave),
    }));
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
  afterEach(() => {
    vi.unstubAllEnvs();
    mocks.ip = "192.0.2.1";
  });

  /** Conta de verdade, por chave, como o banco faz. */
  const contar = () => {
    const usos = new Map<string, number>();
    mocks.checkRateLimit.mockImplementation(async (chave: string, limite: number) => {
      usos.set(chave, (usos.get(chave) ?? 0) + 1);
      return { allowed: usos.get(chave)! <= limite, retryAfter: 60 };
    });
  };
  const situacoes = async (vezes: number) => {
    const lista: number[] = [];
    for (let i = 0; i < vezes; i++)
      lista.push((await mocks.post({ request: pedido(null) })).status);
    return lista;
  };

  it("60 pessoas sem conta no mesmo endereço marcam na mesma hora; a 61ª espera", async () => {
    contar();
    const r = await situacoes(61);
    expect(r.slice(0, 60).every((s) => s === 201)).toBe(true);
    expect(r[60]).toBe(429);
    expect(mocks.warn).not.toHaveBeenCalledWith("public_booking_sem_endereco");
  });

  it("sem endereço vindo do proxy: ninguém divide limite, e o log avisa", async () => {
    contar();
    mocks.ip = "unknown";
    expect((await situacoes(200)).every((s) => s === 201)).toBe(true);
    expect(chaves()).toEqual([]);
    expect(mocks.warn).toHaveBeenCalledWith("public_booking_sem_endereco");
  });

  it("sem endereço, o não sou robô e o freio por número continuam valendo", async () => {
    mocks.ip = "unknown";
    mocks.rpc.mockResolvedValue({
      data: [{ ok: false, appointment_id: null, client_id: null, error: "limite_do_numero" }],
      error: null,
    });
    const freio = await mocks.post({ request: pedido(null) });
    expect(freio.status).toBe(409);
    expect(await freio.json()).toEqual({ ok: false, code: "ENTRE_PARA_MARCAR" });
    vi.stubEnv("TURNSTILE_DESLIGADO", "");
    vi.stubEnv("TURNSTILE_SECRET", "segredo-de-teste");
    vi.stubEnv("TURNSTILE_SITE_KEY", "chave-de-teste");
    mocks.rpc.mockClear();
    expect((await mocks.post({ request: pedido(null) })).status).toBe(403);
    expect(reservou()).toBe(false);
  });

  it("sem endereço, quem entrou na conta continua com as 10 dela", async () => {
    contar();
    mocks.ip = "unknown";
    const r: number[] = [];
    for (let i = 0; i < 11; i++) {
      r.push((await mocks.post({ request: pedido("token-da-a") })).status);
    }
    expect(r).toEqual([...Array(10).fill(201), 429]);
    expect(mocks.warn).not.toHaveBeenCalledWith("public_booking_sem_endereco");
  });

  it("endereço lotado: quem entrou na conta marca, o convidado espera", async () => {
    cheias = [LOTADO];
    expect((await mocks.post({ request: pedido("token-da-a") })).status).toBe(201);
    expect(chaves()).not.toContain(LOTADO);
    mocks.rpc.mockClear();
    expect((await mocks.post({ request: pedido(null) })).status).toBe(429);
    expect(mocks.checkRateLimit).toHaveBeenCalledWith(LOTADO, 60, 3600);
    expect(reservou()).toBe(false);
  });

  it("tentativas do endereço esgotadas: valem para o convidado e para o token inventado", async () => {
    const TENTATIVAS = "public_booking_captcha:192.0.2.1";
    cheias = [TENTATIVAS];
    expect((await mocks.post({ request: pedido("token-da-a") })).status).toBe(201);
    mocks.rpc.mockClear();
    for (const quem of [null, "token-adulterado"]) {
      expect((await mocks.post({ request: pedido(quem) })).status).toBe(429);
    }
    expect(mocks.checkRateLimit).toHaveBeenCalledWith(TENTATIVAS, 180, 3600);
    expect(reservou()).toBe(false);
  });

  it("as tentativas de quem entrou também têm fim: 30 por conta", async () => {
    cheias = [`public_booking_tentativas:${CONTA_A}`];
    expect((await mocks.post({ request: pedido("token-da-a") })).status).toBe(429);
    expect(mocks.checkRateLimit).toHaveBeenCalledWith(cheias[0], 30, 3600);
    expect(reservou()).toBe(false);
  });

  it("quem entrou na conta também passa pelo não sou robô", async () => {
    vi.stubEnv("TURNSTILE_DESLIGADO", "");
    vi.stubEnv("TURNSTILE_SECRET", "segredo-de-teste");
    vi.stubEnv("TURNSTILE_SITE_KEY", "chave-de-teste");
    const r = await mocks.post({ request: pedido("token-da-a") });
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ ok: false, code: "CAPTCHA_REQUIRED" });
    expect(reservou()).toBe(false);
  });

  it("serviço de login no limite dele: tentar de novo, sem virar convidado", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: { status: 429 } });
    expect((await mocks.post({ request: pedido("token-da-a") })).status).toBe(503);
    expect(chaves()).toEqual(["public_booking_login:192.0.2.1"]);
  });

  it("a conta também tem limite: 10 por hora, onde estiver", async () => {
    cheias = [`public_booking_conta:${CONTA_A}`];
    expect((await mocks.post({ request: pedido("token-da-a") })).status).toBe(429);
    expect(mocks.checkRateLimit).toHaveBeenCalledWith(cheias[0], 10, 3600);
    expect(reservou()).toBe(false);
  });

  it("token inventado não foge do limite do endereço", async () => {
    cheias = [LOTADO];
    expect((await mocks.post({ request: pedido("token-adulterado") })).status).toBe(429);
    expect(reservou()).toBe(false);
  });

  it("tokens inventados em série param antes de consultar o login", async () => {
    cheias = ["public_booking_login:192.0.2.1"];
    expect((await mocks.post({ request: pedido("token-adulterado") })).status).toBe(429);
    expect(mocks.checkRateLimit).toHaveBeenCalledWith(cheias[0], 300, 3600);
    expect(mocks.getUser).not.toHaveBeenCalled();
  });
});
