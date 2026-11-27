/**
 * B11.2 — webhook que fecha a cobrança do cliente final (customer_payments
 * STRIPE), por COMPORTAMENTO: o POST real de /webhook/stripe, com a assinatura
 * HMAC de verdade (verifyWebhook não é simulado), o mock ÚNICO do Supabase (C11)
 * em modo estrito e só o cliente da Stripe simulado.
 *
 * Prova: pago/Pix pendente/assíncrono/expirado; conferência de sessão, valor,
 * moeda e destino (divergência = alerta gravado e nada pago); transições
 * condicionais e idempotentes (evento repetido sem efeito, PAID não regride);
 * pago em linha CANCELLED vira PAID com alerta; sessão de assinatura ignorada;
 * assinatura inválida recusada.
 */
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  pi: null as null | Record<string, unknown>,
  retrieves: [] as Array<{ id: string; opts: unknown }>,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
// verifyWebhook fica REAL; só o cliente da Stripe é simulado
vi.mock("@/lib/stripe.server", async (orig) => ({
  ...(await orig<typeof import("@/lib/stripe.server")>()),
  createStripeClient: () => ({
    paymentIntents: {
      retrieve: async (id: string, opts?: unknown) => {
        estado.retrieves.push({ id, opts });
        if (!estado.pi) throw new Error("No such payment_intent");
        return estado.pi;
      },
    },
  }),
}));

const SEGREDO = "whsec_teste_b11";
const PAG = "11111111-2222-4333-8444-555555555555";
const LOJA = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const SUB = "acct_loja1";
const SESSAO = "cs_test_1";

function linha(extra: Record<string, unknown> = {}) {
  return {
    id: PAG,
    shop_id: LOJA,
    status: "PENDING",
    provider: "STRIPE",
    amount_cents: 5000,
    method: "CARD",
    provider_checkout_session_id: SESSAO,
    stripe_destination_account: SUB,
    provider_payment_id: null,
    provider_charge_id: null,
    paid_at: null,
    failure_reason: null,
    updated_at: "2026-11-27T10:00:00Z",
    ...extra,
  };
}

function montar(l: Record<string, unknown> | null = linha(), erros = {}) {
  estado.sb = makeSupabaseMock(
    {
      customer_payments: l ? [l] : [],
      payment_provider_events: [],
    },
    {
      gravar: true,
      erros,
      unicas: { payment_provider_events: ["provider", "event_id"] },
    },
  );
}

function pi(extra: Record<string, unknown> = {}) {
  return {
    id: "pi_1",
    amount: 5000,
    currency: "brl",
    status: "succeeded",
    created: 1_765_000_000,
    metadata: { brizu_pagamento: PAG, brizu_agendamento: "ag-1" },
    on_behalf_of: SUB,
    transfer_data: { destination: SUB },
    payment_method_types: ["card", "pix"],
    latest_charge: {
      id: "ch_1",
      created: 1_765_000_100,
      payment_method_details: { type: "card" },
    },
    ...extra,
  };
}

function sessao(extra: Record<string, unknown> = {}) {
  return {
    id: SESSAO,
    object: "checkout.session",
    mode: "payment",
    amount_total: 5000,
    currency: "brl",
    payment_status: "paid",
    payment_intent: "pi_1",
    client_reference_id: PAG,
    metadata: { brizu_pagamento: PAG, brizu_agendamento: "ag-1" },
    ...extra,
  };
}

async function enviar(
  tipo: string,
  objeto: unknown,
  opcoes: { id?: string; assinar?: string; conta?: string } = {},
) {
  const corpo = JSON.stringify({
    id: opcoes.id ?? "evt_1",
    type: tipo,
    ...(opcoes.conta ? { account: opcoes.conta } : {}),
    data: { object: objeto },
  });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", opcoes.assinar ?? SEGREDO)
    .update(`${t}.${corpo}`)
    .digest("hex");
  const { Route } = await import("@/routes/webhook/stripe");
  const POST = (
    Route as unknown as {
      options: { server: { handlers: { POST: (a: { request: Request }) => Promise<Response> } } };
    }
  ).options.server.handlers.POST;
  return POST({
    request: new Request("http://localhost/webhook/stripe?env=sandbox", {
      method: "POST",
      headers: { "stripe-signature": `t=${t},v1=${v1}`, "content-type": "application/json" },
      body: corpo,
    }),
  });
}

const gravacoes = () =>
  estado.sb!.chamadas.filter(
    (c) => c.tabela === "customer_payments" && (c.operacao === "update" || c.operacao === "insert"),
  );
const alertas = () =>
  estado.sb!.chamadas.filter(
    (c) => c.tabela === "payment_provider_events" && c.operacao === "insert",
  );

type Consulta = {
  select(colunas: string): Consulta;
  eq(coluna: string, valor: unknown): Consulta;
  maybeSingle(): Promise<{ data: unknown }>;
  insert(linha: Record<string, unknown>): Promise<unknown>;
};
/** O mock tipa o builder como unknown; aqui só o pedaço que o teste usa. */
const db = () => estado.sb as unknown as { from(tabela: string): Consulta };

async function status(): Promise<Record<string, unknown>> {
  const { data } = await db().from("customer_payments").select("*").eq("id", PAG).maybeSingle();
  return data as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.PAYMENTS_SANDBOX_WEBHOOK_SECRET = SEGREDO;
  estado.pi = pi();
  estado.retrieves = [];
  montar();
});

describe("B11.2 — pagamento confirmado", () => {
  it("cartão pago: PAID com paid_at, payment_intent, charge e meio real", async () => {
    const r = await enviar("checkout.session.completed", sessao());
    expect(r.status).toBe(200);
    const l = await status();
    expect(l).toMatchObject({
      status: "PAID",
      provider_payment_id: "pi_1",
      provider_charge_id: "ch_1",
      method: "CARD",
    });
    expect(l.paid_at).toBe(new Date(1_765_000_100 * 1000).toISOString());
    // a gravação é condicional ao status lido
    expect(gravacoes()[0].filtros).toContainEqual(["eq", "status", "PENDING"]);
    expect(estado.retrieves[0]).toEqual({ id: "pi_1", opts: { expand: ["latest_charge"] } });
    expect(alertas()).toEqual([]);
  });

  it("evento repetido: 200 e nenhuma gravação nova (idempotente)", async () => {
    await enviar("checkout.session.completed", sessao());
    const antes = gravacoes().length;
    const r = await enviar("checkout.session.completed", sessao());
    expect(r.status).toBe(200);
    expect(gravacoes().length).toBe(antes);
    expect((await status()).status).toBe("PAID");
  });

  it("Pix pendente → PROCESSING com meio PIX; depois async_payment_succeeded → PAID", async () => {
    estado.pi = pi({
      status: "requires_action",
      latest_charge: null,
      payment_method_types: ["pix"],
    });
    expect(
      (await enviar("checkout.session.completed", sessao({ payment_status: "unpaid" }))).status,
    ).toBe(200);
    expect(await status()).toMatchObject({
      status: "PROCESSING",
      method: "PIX",
      provider_payment_id: "pi_1",
    });

    estado.pi = pi({
      latest_charge: {
        id: "ch_pix",
        created: 1_765_000_500,
        payment_method_details: { type: "pix" },
      },
    });
    expect(
      (await enviar("checkout.session.async_payment_succeeded", sessao(), { id: "evt_2" })).status,
    ).toBe(200);
    expect(await status()).toMatchObject({
      status: "PAID",
      method: "PIX",
      provider_charge_id: "ch_pix",
    });
    expect(alertas()).toEqual([]);
  });

  it("Pix que falha: async_payment_failed → FAILED; não regride um PAID", async () => {
    montar(linha({ status: "PROCESSING", method: "PIX" }));
    estado.pi = pi({
      status: "requires_payment_method",
      latest_charge: null,
      payment_method_types: ["pix"],
      last_payment_error: { code: "payment_intent_payment_attempt_expired" },
    });
    await enviar("checkout.session.async_payment_failed", sessao({ payment_status: "unpaid" }));
    expect(await status()).toMatchObject({
      status: "FAILED",
      failure_reason: "payment_intent_payment_attempt_expired",
    });

    montar(linha({ status: "PAID" }));
    const r = await enviar("checkout.session.async_payment_failed", sessao(), { id: "evt_3" });
    expect(r.status).toBe(200);
    expect((await status()).status).toBe("PAID");
    expect(gravacoes()).toEqual([]);
  });

  it("pago sem meio informado pela Stripe: não-2xx, nunca herda o palpite da linha", async () => {
    estado.pi = pi({ latest_charge: "ch_1", payment_method_types: ["card", "pix"] });
    const r = await enviar("checkout.session.completed", sessao());
    expect(r.status).not.toBe(200);
    expect((await status()).status).toBe("PENDING");
    expect(gravacoes()).toEqual([]);
  });

  it("sessão diz pago mas o PaymentIntent não confirmou: não-2xx para a Stripe reenviar", async () => {
    estado.pi = pi({ status: "processing" });
    const r = await enviar("checkout.session.completed", sessao());
    expect(r.status).not.toBe(200);
    expect((await status()).status).toBe("PENDING");
  });
});

describe("B11.2 — expiração", () => {
  it("expired em PENDING → EXPIRED; em PAID ou CANCELLED, nada muda", async () => {
    await enviar(
      "checkout.session.expired",
      sessao({ payment_status: "unpaid", payment_intent: null }),
    );
    expect((await status()).status).toBe("EXPIRED");

    for (const st of ["PAID", "CANCELLED"]) {
      montar(linha({ status: st }));
      const r = await enviar("checkout.session.expired", sessao({ payment_intent: null }));
      expect(r.status).toBe(200);
      expect((await status()).status).toBe(st);
      expect(gravacoes()).toEqual([]);
    }
  });
});

describe("B11.2 — conferência e alertas", () => {
  it.each([
    ["valor da sessão diferente", () => sessao({ amount_total: 4999 }), "sessao_diverge_da_linha"],
    ["moeda diferente", () => sessao({ currency: "usd" }), "sessao_diverge_da_linha"],
    ["outra sessão", () => sessao({ id: "cs_outra" }), "sessao_diverge_da_linha"],
  ])("%s: alerta gravado e nada pago", async (_nome, fazer, motivo) => {
    const r = await enviar("checkout.session.completed", fazer());
    expect(r.status).toBe(200);
    expect((await status()).status).toBe("PENDING");
    expect(gravacoes()).toEqual([]);
    expect(alertas()[0].dados).toMatchObject({
      provider: "stripe_cliente_alerta",
      event_id: `evt_1:${motivo}`,
      processing_status: "failed",
      processing_error: motivo,
      shop_id: LOJA,
    });
  });

  it.each([
    ["destino diferente", { transfer_data: { destination: "acct_intruso" } }],
    ["on_behalf_of diferente", { on_behalf_of: "acct_intruso" }],
    ["valor do PaymentIntent diferente", { amount: 50 }],
    ["PaymentIntent de outro pagamento", { metadata: { brizu_pagamento: "outro" } }],
  ])("%s: alerta e nada pago", async (_nome, extra) => {
    estado.pi = pi(extra);
    const r = await enviar("checkout.session.completed", sessao());
    expect(r.status).toBe(200);
    expect((await status()).status).toBe("PENDING");
    expect(alertas()[0].dados).toMatchObject({
      processing_error: "payment_intent_diverge_da_linha",
    });
  });

  it("linha sem sessão gravada: aceita pela referência do cliente e grava a sessão", async () => {
    montar(linha({ provider_checkout_session_id: null }));
    await enviar("checkout.session.completed", sessao());
    expect(await status()).toMatchObject({ status: "PAID", provider_checkout_session_id: SESSAO });
  });

  it("pago numa linha CANCELLED: grava PAID e registra alerta (dinheiro não some)", async () => {
    montar(linha({ status: "CANCELLED" }));
    const r = await enviar("checkout.session.completed", sessao());
    expect(r.status).toBe(200);
    expect((await status()).status).toBe("PAID");
    expect(alertas()[0].dados).toMatchObject({ processing_error: "pago_em_linha_cancelled" });
    // o alerta vem ANTES da gravação do status
    const ordem = estado.sb!.chamadas.map((c) => `${c.tabela}.${c.operacao}`);
    expect(ordem.indexOf("payment_provider_events.insert")).toBeLessThan(
      ordem.indexOf("customer_payments.update"),
    );
  });

  it("alerta não gravado: nada muda e a Stripe reenvia", async () => {
    montar(linha({ status: "CANCELLED" }), {
      "payment_provider_events.insert": { message: "falhou" },
    });
    const r = await enviar("checkout.session.completed", sessao());
    expect(r.status).not.toBe(200);
    expect((await status()).status).toBe("CANCELLED");
  });

  it("reentrega do mesmo alerta (23505) não trava o evento", async () => {
    montar(linha({ status: "CANCELLED" }));
    await db().from("payment_provider_events").insert({
      provider: "stripe_cliente_alerta",
      event_id: "evt_1:pago_em_linha_cancelled",
    });
    const r = await enviar("checkout.session.completed", sessao());
    expect(r.status).toBe(200);
    expect((await status()).status).toBe("PAID");
  });

  it("evento vindo de uma subconta (event.account): alerta e nada pago", async () => {
    const r = await enviar("checkout.session.completed", sessao(), { conta: SUB });
    expect(r.status).toBe(200);
    expect((await status()).status).toBe("PENDING");
    expect(estado.retrieves).toEqual([]);
    expect(alertas()[0].dados).toMatchObject({ processing_error: "evento_de_subconta" });
  });

  it("pagamento inexistente: alerta, 200", async () => {
    montar(null);
    const r = await enviar("checkout.session.completed", sessao());
    expect(r.status).toBe(200);
    expect(alertas()[0].dados).toMatchObject({ processing_error: "pagamento_inexistente" });
  });

  it("falha de leitura do banco: não-2xx (a Stripe reenvia), nada gravado", async () => {
    montar(linha(), { "customer_payments.select": { message: "timeout" } });
    const r = await enviar("checkout.session.completed", sessao());
    expect(r.status).not.toBe(200);
    expect(gravacoes()).toEqual([]);
  });
});

describe("B11.2 — fronteiras", () => {
  it("sessão de assinatura (sem brizu_pagamento) não é tocada", async () => {
    const r = await enviar(
      "checkout.session.completed",
      sessao({ mode: "subscription", metadata: { shop_id: LOJA } }),
    );
    expect(r.status).toBe(200);
    expect(estado.retrieves).toEqual([]);
    expect(gravacoes()).toEqual([]);
    expect(alertas()).toEqual([]);
  });

  it("assinatura HMAC inválida: recusado, nada lido nem gravado", async () => {
    const r = await enviar("checkout.session.completed", sessao(), { assinar: "whsec_errado" });
    expect(r.status).toBe(400);
    expect(estado.sb!.chamadas).toEqual([]);
  });
});
