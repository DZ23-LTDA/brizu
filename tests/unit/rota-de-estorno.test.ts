/**
 * POST /api/payments/:paymentId/refund por COMPORTAMENTO: a rota, a sessão, assertDonaDaLoja,
 * withIdempotency e requestRefund são os reais. Simulados só a borda: o createClient do Supabase
 * (token e papel), o banco do servidor e a Stripe. O papel no banco é provado em
 * tests/sql/devolucao-e-valor-retido.sql.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  donas: {} as Record<string, string[]>,
  ordem: [] as string[],
}));
const stripe = vi.hoisted(() => ({
  refunds: { create: vi.fn(), list: vi.fn(), retrieve: vi.fn() },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("stripe", () => ({
  default: class {
    constructor() {
      return stripe;
    }
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const real = await importOriginal<typeof import("@supabase/supabase-js")>();
  const { makeSupabaseMock } = await import("../setup/supabase-mock");
  return {
    ...real,
    createClient: () => ({
      auth: {
        // o token de teste é "h.p.<pessoa>"
        getClaims: async (token: string) => ({
          data: { claims: { sub: token.split(".")[2] } },
          error: null,
        }),
      },
      rpc: makeSupabaseMock(
        {},
        {
          rpc: {
            brizu_dona_da_loja: (a) => {
              const { _shop_id, _user_id } = a as { _shop_id: string; _user_id: string };
              estado.ordem.push("papel");
              return (estado.donas[_user_id] ?? []).includes(_shop_id);
            },
          },
        },
      ).rpc,
    }),
  };
});

const LOJA = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const LOJA_B = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const PAG = "11111111-2222-4333-8444-555555555555";
const RES = "99999999-8888-4777-8666-555555555555";

const pagamento = (extra: Record<string, unknown> = {}) => ({
  id: PAG,
  shop_id: LOJA,
  status: "PAID",
  provider: "STRIPE",
  provider_payment_id: "pi_1",
  amount_cents: 5000,
  refunded_cents: 0,
  method: "CARD",
  created_at: "2026-11-27T10:00:00Z",
  ...extra,
});

function montar(linha = pagamento()) {
  estado.ordem = [];
  estado.sb = makeSupabaseMock(
    { customer_payments: [linha], customer_payment_refunds: [], idempotency_keys: [] },
    {
      gravar: true,
      rpc: {
        brizu_reservar_estorno: () => {
          estado.ordem.push("reserva");
          return [{ id: RES, amount_cents: 5000, status: "RESERVED", criado: true }];
        },
        brizu_aplicar_estorno: (a) =>
          (a as { _stripe_status: string })._stripe_status === "succeeded" ? "SUCCEEDED" : "FAILED",
      },
    },
  );
}

type Handler = (a: { request: Request; params: { paymentId: string } }) => Promise<Response>;
let pedido = 0;
async function devolver(quem: string | null, corpo: unknown = {}) {
  const { Route } = await import("@/routes/api/payments/$paymentId/refund");
  const POST = (Route as unknown as { options: { server: { handlers: Record<string, Handler> } } })
    .options.server.handlers.POST!;
  const r = await POST({
    request: new Request(`https://brizu.test/api/payments/${PAG}/refund`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": `estorno-rota-${++pedido}`,
        ...(quem ? { authorization: `Bearer h.p.${quem}` } : {}),
      },
      body: JSON.stringify(corpo),
    }),
    params: { paymentId: PAG },
  });
  return { status: r.status, corpo: (await r.json()) as Record<string, unknown> };
}
/** nada mexeu no pagamento, na reserva nem na Stripe */
function nadaMudou(linha = pagamento()) {
  expect(estado.ordem).not.toContain("reserva");
  expect(stripe.refunds.create).not.toHaveBeenCalled();
  expect(
    estado.sb!.chamadas.filter((c) => c.tabela === "customer_payments" && c.operacao !== "select"),
  ).toEqual([]);
  expect(linha.refunded_cents).toBe(0);
}

// a carga dos módulos da rota não conta no tempo do primeiro caso
beforeAll(async () => {
  await import("@/routes/api/payments/$paymentId/refund");
  await import("@/lib/financeiro/payments.server");
}, 60_000);

beforeEach(() => {
  vi.clearAllMocks();
  process.env.SUPABASE_URL = "https://banco.test";
  process.env.SUPABASE_PUBLISHABLE_KEY = "sb_publishable_teste";
  process.env.STRIPE_SECRET_KEY = "sk_test_simulado";
  estado.donas = { dona: [LOJA], socia: [LOJA], "dona-b": [LOJA_B] };
  stripe.refunds.list.mockReturnValue({ async *[Symbol.asyncIterator]() {} });
  stripe.refunds.create.mockResolvedValue({
    id: "re_1",
    status: "succeeded",
    amount: 5000,
    payment_intent: "pi_1",
  });
  montar();
});

describe("rota de estorno, chamada de verdade", () => {
  it.each(["dona", "socia"])("%s devolve, e o papel é conferido antes de reservar", async (q) => {
    expect(await devolver(q)).toEqual({
      status: 200,
      corpo: { ok: true, data: { status: "REFUNDED" } },
    });
    expect(estado.ordem).toEqual(["papel", "reserva"]);
    expect(stripe.refunds.create).toHaveBeenCalledTimes(1);
  });

  it.each(["gerente", "dona-b"])("%s não devolve: 403, e nada muda", async (q) => {
    expect((await devolver(q)).status).toBe(403);
    nadaMudou();
  });

  it("sem sessão: 401, e nada muda", async () => {
    expect((await devolver(null)).status).toBe(401);
    nadaMudou();
  });

  it.each(["LOCAL", "WOOVI"])("pagamento %s: 409 e nada gravado", async (provider) => {
    const linha = pagamento({ provider, provider_payment_id: null });
    montar(linha);
    expect(await devolver("dona")).toMatchObject({
      status: 409,
      corpo: { ok: false, error: { message: "refund_provider_not_supported" } },
    });
    nadaMudou(linha);
  });

  it("repasse a refazer: 409 com o motivo próprio, sem chamar a Stripe nem gravar a resposta do pedido", async () => {
    estado.sb = makeSupabaseMock(
      { customer_payments: [pagamento()], customer_payment_refunds: [], idempotency_keys: [] },
      {
        gravar: true,
        rpc: {
          brizu_reservar_estorno: () => ({
            data: null,
            error: { code: "P0001", message: "REFUND_TRANSFER_PENDING" },
          }),
        },
      },
    );
    expect(await devolver("dona")).toMatchObject({
      status: 409,
      corpo: { error: { message: "refund_transfer_pending" } },
    });
    expect(stripe.refunds.create).not.toHaveBeenCalled();
    // o mesmo pedido precisa valer depois que o valor voltar
    expect(
      estado.sb!.chamadas.some(
        (c) => c.tabela === "idempotency_keys" && JSON.stringify(c).includes("refund_transfer"),
      ),
    ).toBe(false);
  });

  it("a Stripe recusa com 400: 409 com o motivo próprio, depois de reler a lista dela", async () => {
    stripe.refunds.create.mockRejectedValue(
      Object.assign(new Error("x"), { type: "StripeInvalidRequestError", statusCode: 400 }),
    );
    expect(await devolver("dona")).toMatchObject({
      status: 409,
      corpo: { error: { message: "refund_rejected_by_provider" } },
    });
    expect(stripe.refunds.list).toHaveBeenCalled();
  });
});
