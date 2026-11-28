/**
 * B11.4 — rota pública de pagamento do agendamento, por COMPORTAMENTO: o POST
 * real com o token, mock único do Supabase (C11) e a cobrança da B11.1 simulada
 * só na fronteira (o que ela RECEBE prova quem a rota acha que pediu).
 *
 * Acesso cruzado: o solicitante sai SÓ do token (campos a mais no corpo são
 * ignorados); token vencido, adulterado ou de outra chave = 401 sem chamar nada;
 * a situação só é lida se o agendamento ainda for da loja e do cliente do token.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

type Handler = (c: { request: Request }) => Promise<Response>;
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  rotas: {} as Record<string, { GET?: Handler; POST?: Handler }>,
  cobranca: vi.fn(),
  fabrica: vi.fn(),
  limite: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute:
    (caminho: string) => (opcoes: { server: { handlers: { GET?: Handler; POST?: Handler } } }) => {
      estado.rotas[caminho] = opcoes.server.handlers;
      return opcoes;
    },
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/rate-limit.server", () => ({
  checkRateLimit: (...a: unknown[]) => estado.limite(...a),
  getClientIp: () => "192.0.2.10",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/quest/cobranca-cliente.server", async (orig) => ({
  ...(await orig<typeof import("@/lib/quest/cobranca-cliente.server")>()),
  cobrancaDoAgendamento: (...a: unknown[]) => estado.cobranca(...a),
}));
vi.mock("@/lib/quest/payments.server", async (orig) => ({
  ...(await orig<typeof import("@/lib/quest/payments.server")>()),
  clienteStripeDaPlataforma: () => estado.fabrica(),
}));
vi.mock("@/lib/marketplace-analytics.server", () => ({ recordCompletedBooking: vi.fn() }));

const LOJA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OUTRA_LOJA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CLIENTE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const AG = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const OUTRO_AG = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const SERVICO = "ffffffff-ffff-4fff-8fff-ffffffffffff";

function montar(extra: Record<string, Array<Record<string, unknown>>> = {}) {
  estado.sb = makeSupabaseMock(
    {
      appointments: [
        { id: AG, shop_id: LOJA, client_id: CLIENTE },
        { id: OUTRO_AG, shop_id: OUTRA_LOJA, client_id: CLIENTE },
      ],
      customer_payments: [],
      tenant_payment_accounts: [],
      services: [{ id: SERVICO, shop_id: LOJA, price: 80, active: true, public_visible: true }],
      ...extra,
    },
    { gravar: true },
  );
}

async function token(
  posse = { agendamentoId: AG, lojaId: LOJA, clienteId: CLIENTE },
  agora?: number,
) {
  const { emitirTokenDoAgendamento } = await import("@/lib/quest/token-agendamento.server");
  return emitirTokenDoAgendamento(posse, agora);
}

async function post(corpo: unknown) {
  await import("@/routes/api/public/agendamento-pagamento");
  return estado.rotas["/api/public/agendamento-pagamento"].POST!({
    request: new Request("https://x.invalid/api/public/agendamento-pagamento", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(corpo),
    }),
  });
}

async function get(q: string) {
  await import("@/routes/api/public/agendamento-pagamento");
  return estado.rotas["/api/public/agendamento-pagamento"].GET!({
    request: new Request(`https://x.invalid/api/public/agendamento-pagamento?${q}`),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.SUPABASE_SERVICE_ROLE_KEY = "chave-de-servico-de-teste";
  estado.limite.mockResolvedValue({ allowed: true });
  estado.fabrica.mockReturnValue({ checkout: {} });
  estado.cobranca.mockResolvedValue({
    tipo: "checkout",
    url: "https://checkout.stripe.com/c/pay/cs_1",
    pagamentoId: "99999999-9999-4999-8999-999999999999",
    valorCentavos: 8000,
  });
  montar();
});

describe("B11.4 — pagar com o token", () => {
  it("o solicitante sai do TOKEN; campos no corpo são ignorados", async () => {
    const r = await post({
      token: await token(),
      acao: "pagar",
      // tentativa de apontar outro agendamento/loja pelo corpo
      agendamentoId: OUTRO_AG,
      lojaId: OUTRA_LOJA,
      clienteId: "00000000-0000-4000-8000-000000000000",
    });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, data: { tipo: "checkout" } });
    expect(estado.cobranca).toHaveBeenCalledTimes(1);
    const [agendamento, solicitante] = estado.cobranca.mock.calls[0];
    expect(agendamento).toBe(AG);
    expect(solicitante).toEqual({ lojaId: LOJA, clienteId: CLIENTE });
  });

  it.each([
    ["vencido", async () => token(undefined, Date.now() - 3 * 60 * 60 * 1000)],
    [
      "adulterado (outro agendamento nos dados)",
      async () => {
        const [v, d, s] = (await token()).split(".");
        const o = JSON.parse(Buffer.from(d, "base64url").toString());
        o.a = OUTRO_AG;
        return [v, Buffer.from(JSON.stringify(o)).toString("base64url"), s].join(".");
      },
    ],
    [
      "de outra chave de servidor",
      async () => {
        const t = await token();
        process.env.SUPABASE_SERVICE_ROLE_KEY = "chave-trocada";
        return t;
      },
    ],
    ["lixo", async () => "v1.lixo.lixo"],
  ])("token %s: 401 e nada é chamado", async (_n, fazer) => {
    const t = await fazer();
    const r = await post({ token: t, acao: "pagar" });
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ ok: false, code: "TOKEN_INVALIDO" });
    expect(estado.cobranca).not.toHaveBeenCalled();
    expect(estado.fabrica).not.toHaveBeenCalled();
  });

  it("token de OUTRO agendamento só alcança o agendamento dele", async () => {
    const r = await post({
      token: await token({ agendamentoId: OUTRO_AG, lojaId: OUTRA_LOJA, clienteId: CLIENTE }),
      acao: "pagar",
    });
    expect(r.status).toBe(200);
    expect(estado.cobranca.mock.calls[0][0]).toBe(OUTRO_AG);
    expect(estado.cobranca.mock.calls[0][1]).toEqual({ lojaId: OUTRA_LOJA, clienteId: CLIENTE });
  });

  it("Stripe de produção bloqueada fora de produção: devolve o motivo, sem erro", async () => {
    estado.cobranca.mockResolvedValue({
      tipo: "indisponivel",
      motivo: "stripe_producao_bloqueada",
    });
    const r = await post({ token: await token(), acao: "pagar" });
    expect(await r.json()).toEqual({
      ok: true,
      data: { tipo: "indisponivel", motivo: "stripe_producao_bloqueada" },
    });
  });

  it("'já pago' separa pago de Pix aguardando (nunca diz pago para o Pix pendente)", async () => {
    estado.cobranca.mockResolvedValue({ tipo: "ja_pago" });
    montar({
      customer_payments: [
        { shop_id: LOJA, appointment_id: AG, provider: "STRIPE", status: "PROCESSING" },
      ],
    });
    expect(await (await post({ token: await token(), acao: "pagar" })).json()).toMatchObject({
      data: { tipo: "ja_pago", situacao: "aguardando" },
    });
    montar({
      customer_payments: [
        { shop_id: LOJA, appointment_id: AG, provider: "STRIPE", status: "PAID" },
      ],
    });
    expect(await (await post({ token: await token(), acao: "pagar" })).json()).toMatchObject({
      data: { tipo: "ja_pago", situacao: "pago" },
    });
  });

  it("falha da cobrança vira 'tente de novo' (200), sem vazar o erro", async () => {
    estado.cobranca.mockRejectedValue(new Error("stripe caiu"));
    const r = await post({ token: await token(), acao: "pagar" });
    expect(await r.json()).toEqual({
      ok: true,
      data: { tipo: "indisponivel", motivo: "tentar_de_novo" },
    });
  });

  it("corpo inválido: 400; limite estourado: 429", async () => {
    expect((await post({ acao: "pagar" })).status).toBe(400);
    expect((await post({ token: await token(), acao: "apagar" })).status).toBe(400);
    estado.limite.mockResolvedValue({ allowed: false, retryAfter: 60 });
    expect((await post({ token: await token(), acao: "pagar" })).status).toBe(429);
  });
});

describe("B11.4 — consultar a situação", () => {
  it.each([
    [["PAID"], "pago"],
    [["PROCESSING"], "aguardando"],
    [["REFUNDED"], "estornado"],
    [["CHARGEBACK"], "contestado"],
    [["PAID", "CHARGEBACK"], "contestado"],
    // a MESMA regra do painel: entre dinheiro recebido, vale o mais recente
    [["CHARGEBACK", "PAID"], "pago"],
    [["PENDING", "EXPIRED"], "pendente"],
    [[], "sem_cobranca"],
  ])("%j -> %s", async (status, esperado) => {
    montar({
      // a ordem da lista é a ordem no tempo (a última é a mais recente)
      customer_payments: (status as string[]).map((s, i) => ({
        shop_id: LOJA,
        appointment_id: AG,
        provider: "STRIPE",
        status: s,
        amount_cents: 1000,
        method: "CARD",
        created_at: `2026-11-28T10:0${i}:00Z`,
      })),
    });
    const r = await post({ token: await token(), acao: "consultar" });
    expect(await r.json()).toEqual({ ok: true, data: { situacao: esperado } });
    expect(estado.cobranca).not.toHaveBeenCalled();
  });

  it("agendamento que já não é da loja/cliente do token: nada é revelado", async () => {
    montar({
      appointments: [{ id: AG, shop_id: OUTRA_LOJA, client_id: CLIENTE }],
      customer_payments: [
        { shop_id: LOJA, appointment_id: AG, provider: "STRIPE", status: "PAID" },
      ],
    });
    const r = await post({ token: await token(), acao: "consultar" });
    expect(await r.json()).toEqual({ ok: true, data: { situacao: "sem_cobranca" } });
  });
});

describe("B11.4 — previsão pública e cobrança após agendar", () => {
  it("previsão: só cobra online com conta ativa, meio e política", async () => {
    montar({
      tenant_payment_accounts: [
        {
          shop_id: LOJA,
          stripe_status: "ACTIVE",
          card_enabled: true,
          pix_enabled: true,
          policy_type: "DEPOSIT",
          deposit_type: "PERCENTAGE",
          deposit_value: 50,
        },
      ],
    });
    const r = await get(`loja=${LOJA}&servico=${SERVICO}`);
    expect(await r.json()).toEqual({
      ok: true,
      data: { cobraOnline: true, valorCentavos: 4000, meios: ["card", "pix"] },
    });
    // serviço de outra loja não revela nada
    const r2 = await get(`loja=${OUTRA_LOJA}&servico=${SERVICO}`);
    expect((await r2.json()).data.cobraOnline).toBe(false);
    expect((await get("loja=x&servico=y")).status).toBe(400);
  });

  it("loja sem política de cobrança: 'sem cobrança' sem tocar na Stripe", async () => {
    const { cobrancaAposAgendar } = await import("@/lib/quest/pagamento-agendamento.server");
    const fabrica = vi.fn();
    expect(
      await cobrancaAposAgendar(
        { agendamentoId: AG, lojaId: LOJA, clienteId: CLIENTE, expiraEm: 0 },
        fabrica,
      ),
    ).toEqual({ tipo: "sem_cobranca" });
    expect(estado.cobranca).not.toHaveBeenCalled();
    expect(fabrica).not.toHaveBeenCalled();
  });

  it("loja com política: abre a cobrança (que grava a reserva antes da Stripe)", async () => {
    montar({ tenant_payment_accounts: [{ shop_id: LOJA, policy_type: "FULL" }] });
    const { cobrancaAposAgendar } = await import("@/lib/quest/pagamento-agendamento.server");
    const r = await cobrancaAposAgendar(
      { agendamentoId: AG, lojaId: LOJA, clienteId: CLIENTE, expiraEm: 0 },
      () => ({ checkout: {} }) as never,
    );
    expect(r).toMatchObject({ tipo: "checkout" });
    expect(estado.cobranca.mock.calls[0].slice(0, 2)).toEqual([
      AG,
      { lojaId: LOJA, clienteId: CLIENTE },
    ]);
  });
});

describe("B11.4 — a rota de agendamento devolve a prova de posse", () => {
  const corpo = {
    shop_id: LOJA,
    professional_id: "12121212-1212-4212-8212-121212121212",
    service_id: SERVICO,
    starts_at: "2030-01-02T12:00:00Z",
    ends_at: "2030-01-02T13:00:00Z",
    guest: { name: "Cliente QA", phone: "11999990000" },
  };
  async function agendar() {
    process.env.TURNSTILE_DESLIGADO = "1";
    await import("@/routes/api/public/booking");
    return estado.rotas["/api/public/booking"].POST!({
      request: new Request("https://x.invalid/api/public/booking", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": "qa-booking-1234" },
        body: JSON.stringify(corpo),
      }),
    });
  }
  function montarAgendamento(politica: string | null) {
    estado.sb = makeSupabaseMock(
      {
        shops: [{ id: LOJA, business_type: "barbearia" }],
        tenant_payment_accounts: politica ? [{ shop_id: LOJA, policy_type: politica }] : [],
        appointments: [],
      },
      {
        rpc: {
          book_appointment_guest: () => [
            { ok: true, appointment_id: AG, client_id: CLIENTE, error: null },
          ],
        },
      },
    );
  }

  it("token com a posse (agendamento, loja do pedido, cliente da RPC) e a cobrança aberta", async () => {
    montarAgendamento("FULL");
    const r = await agendar();
    expect(r.status).toBe(201);
    const j = (await r.json()) as { token: string; pagamento: { tipo: string } };
    const { lerTokenDoAgendamento } = await import("@/lib/quest/token-agendamento.server");
    expect(lerTokenDoAgendamento(j.token)).toMatchObject({
      agendamentoId: AG,
      lojaId: LOJA,
      clienteId: CLIENTE,
    });
    expect(j.pagamento).toMatchObject({ tipo: "checkout" });
    expect(estado.cobranca.mock.calls[0].slice(0, 2)).toEqual([
      AG,
      { lojaId: LOJA, clienteId: CLIENTE },
    ]);
  });

  it("loja sem cobrança online: 'sem cobrança', sem Stripe", async () => {
    montarAgendamento(null);
    const j = (await (await agendar()).json()) as { token: string; pagamento: unknown };
    expect(j.pagamento).toEqual({ tipo: "sem_cobranca" });
    expect(typeof j.token).toBe("string");
    expect(estado.cobranca).not.toHaveBeenCalled();
    expect(estado.fabrica).not.toHaveBeenCalled();
  });

  it("Stripe pendurada: a resposta sai no prazo com o token e 'tente de novo'", async () => {
    montarAgendamento("FULL");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      estado.cobranca.mockImplementation(() => new Promise(() => {}));
      const resposta = agendar();
      const { PRAZO_DA_COBRANCA_MS } = await import("@/routes/api/public/booking");
      await vi.advanceTimersByTimeAsync(PRAZO_DA_COBRANCA_MS + 10);
      const r = await resposta;
      expect(r.status).toBe(201);
      const j = (await r.json()) as { token: string; pagamento: unknown };
      expect(typeof j.token).toBe("string");
      expect(j.pagamento).toEqual({ tipo: "indisponivel", motivo: "tentar_de_novo" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("falha ao abrir a cobrança NÃO desfaz o agendamento (201, 'tente de novo')", async () => {
    montarAgendamento("FULL");
    estado.cobranca.mockRejectedValue(new Error("x"));
    const r = await agendar();
    expect(r.status).toBe(201);
    expect(((await r.json()) as { pagamento: unknown }).pagamento).toEqual({
      tipo: "indisponivel",
      motivo: "tentar_de_novo",
    });
  });
});

describe("B11.4 — limites e vitrine", () => {
  it("consultar e pagar têm limites separados (a espera pelo webhook não bloqueia pagar)", async () => {
    await post({ token: await token(), acao: "consultar" });
    await post({ token: await token(), acao: "pagar" });
    const chaves = estado.limite.mock.calls.map((c) => c[0] as string);
    expect(chaves[0]).toMatch(/^agendamento_pagamento_consulta:/);
    expect(estado.limite.mock.calls[0][1]).toBe(600);
    expect(chaves[1]).toMatch(/^agendamento_pagamento:/);
    expect(estado.limite.mock.calls[1][1]).toBe(30);
  });

  it("previsão não revela preço de serviço inativo ou fora da vitrine", async () => {
    const conta = {
      shop_id: LOJA,
      stripe_status: "ACTIVE",
      card_enabled: true,
      pix_enabled: false,
      policy_type: "FULL",
      deposit_type: null,
      deposit_value: null,
    };
    for (const servico of [
      { id: SERVICO, shop_id: LOJA, price: 80, active: false, public_visible: true },
      { id: SERVICO, shop_id: LOJA, price: 80, active: true, public_visible: false },
    ]) {
      montar({ tenant_payment_accounts: [conta], services: [servico] });
      const j = await (await get(`loja=${LOJA}&servico=${SERVICO}`)).json();
      expect(j.data.cobraOnline).toBe(false);
    }
    montar({
      tenant_payment_accounts: [conta],
      services: [{ id: SERVICO, shop_id: LOJA, price: 80, active: true, public_visible: true }],
    });
    expect((await (await get(`loja=${LOJA}&servico=${SERVICO}`)).json()).data).toEqual({
      cobraOnline: true,
      valorCentavos: 8000,
      meios: ["card"],
    });
  });
});

describe("B11.4 — reserva do horário quando a cobrança não abre", () => {
  const POSSE = { agendamentoId: AG, lojaId: LOJA, clienteId: CLIENTE, expiraEm: 0 };
  function montarComHorario() {
    montar({
      appointments: [
        { id: AG, shop_id: LOJA, client_id: CLIENTE, status: "pending", payment_hold_until: null },
      ],
      tenant_payment_accounts: [{ shop_id: LOJA, policy_type: "FULL" }],
    });
  }
  const reservado = () =>
    (estado.sb!.tabelas.appointments[0] as { payment_hold_until: string | null })
      .payment_hold_until;

  it("falha transitória: grava payment_hold_until com o prazo mínimo (a varredura libera)", async () => {
    montarComHorario();
    estado.cobranca.mockResolvedValue({ tipo: "indisponivel", motivo: "tentar_de_novo" });
    const { cobrancaAposAgendar } = await import("@/lib/quest/pagamento-agendamento.server");
    const { RESERVA_MINIMA_DO_HORARIO_MS } = await import("@/lib/quest/cobranca-cliente.server");
    const antes = Date.now();
    await cobrancaAposAgendar(POSSE, () => ({ checkout: {} }) as never);
    const ate = Date.parse(reservado() ?? "");
    expect(ate).toBeGreaterThanOrEqual(antes + RESERVA_MINIMA_DO_HORARIO_MS);
    expect(ate).toBeLessThan(antes + RESERVA_MINIMA_DO_HORARIO_MS + 60_000);
  });

  it.each(["subconta_inativa", "sem_meio", "taxa_invalida", "stripe_producao_bloqueada"])(
    "recusa definitiva da loja (%s): sem reserva, segue como pagar no local",
    async (motivo) => {
      montarComHorario();
      estado.cobranca.mockResolvedValue({ tipo: "indisponivel", motivo });
      const { cobrancaAposAgendar } = await import("@/lib/quest/pagamento-agendamento.server");
      await cobrancaAposAgendar(POSSE, () => ({ checkout: {} }) as never);
      expect(reservado()).toBeNull();
    },
  );

  it("reserva já gravada (pela cobrança) não é empurrada", async () => {
    montar({
      appointments: [
        {
          id: AG,
          shop_id: LOJA,
          client_id: CLIENTE,
          status: "pending",
          payment_hold_until: "2030-01-01T00:00:00.000Z",
        },
      ],
      tenant_payment_accounts: [{ shop_id: LOJA, policy_type: "FULL" }],
    });
    estado.cobranca.mockResolvedValue({ tipo: "indisponivel", motivo: "tentar_de_novo" });
    const { cobrancaAposAgendar } = await import("@/lib/quest/pagamento-agendamento.server");
    await cobrancaAposAgendar(POSSE, () => ({ checkout: {} }) as never);
    expect(reservado()).toBe("2030-01-01T00:00:00.000Z");
  });

  it("previsão não promete online com a taxa da plataforma inválida", async () => {
    const antes = process.env.PLATFORM_FEE_MODE;
    process.env.PLATFORM_FEE_MODE = "PERCENTAGE";
    process.env.PLATFORM_FEE_PERCENTAGE = "abc";
    try {
      montar({
        tenant_payment_accounts: [
          {
            shop_id: LOJA,
            stripe_status: "ACTIVE",
            card_enabled: true,
            pix_enabled: true,
            policy_type: "FULL",
            deposit_type: null,
            deposit_value: null,
          },
        ],
      });
      const j = await (await get(`loja=${LOJA}&servico=${SERVICO}`)).json();
      expect(j.data.cobraOnline).toBe(false);
    } finally {
      if (antes === undefined) delete process.env.PLATFORM_FEE_MODE;
      else process.env.PLATFORM_FEE_MODE = antes;
      delete process.env.PLATFORM_FEE_PERCENTAGE;
    }
  });
});
