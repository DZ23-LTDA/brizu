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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

afterEach(() => vi.unstubAllEnvs());

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  pi: null as null | Record<string, unknown>,
  retrieves: [] as Array<{ id: string; opts: unknown }>,
  // estornos na Stripe, por id (B11.5)
  refunds: new Map<string, Record<string, unknown>>(),
  refundsDaCobranca: [] as Array<Record<string, unknown>>,
  aplicar: null as null | ((args: Record<string, unknown>) => unknown),
  // contestação na Stripe agora (3310) e o que o banco responde ao registro
  contestacao: null as null | Record<string, unknown>,
  registrar: null as null | ((args: Record<string, unknown>) => unknown),
  // o que o banco responde ao estorno feito no painel (3311), e como ele foi lido na Stripe
  doPainel: null as null | ((args: Record<string, unknown>) => unknown),
  opcoesDoEstorno: null as unknown,
  // cobranças procuradas entre as da assinatura (R64-D)
  procuradasNaAssinatura: [] as string[],
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
// verifyWebhook fica REAL; só o cliente da Stripe é simulado
vi.mock("@/lib/financeiro/stripe.server", async (orig) => ({
  ...(await orig<typeof import("@/lib/financeiro/stripe.server")>()),
  createStripeClient: () => ({
    paymentIntents: {
      retrieve: async (id: string, opts?: unknown) => {
        estado.retrieves.push({ id, opts });
        if (!estado.pi) throw new Error("No such payment_intent");
        return estado.pi;
      },
    },
    refunds: {
      retrieve: async (id: string, opcoes?: unknown) => {
        estado.opcoesDoEstorno = opcoes;
        const r = estado.refunds.get(id);
        if (!r) throw new Error("No such refund");
        return r;
      },
      list: () => ({
        async *[Symbol.asyncIterator]() {
          yield* estado.refundsDaCobranca;
        },
      }),
    },
    disputes: {
      retrieve: async (id: string) => {
        if (!estado.contestacao || estado.contestacao.id !== id) throw new Error("No such dispute");
        return estado.contestacao;
      },
    },
    charges: {
      retrieve: async (id: string) => {
        estado.procuradasNaAssinatura.push(id);
        return { id, payment_intent: "pi_1" };
      },
    },
    invoicePayments: { list: () => ({ async *[Symbol.asyncIterator]() {} }) },
  }),
}));

const SEGREDO = "whsec_teste_b11";
const PAG = "11111111-2222-4333-8444-555555555555";
const LOJA = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const SUB = "acct_loja1";
const SESSAO = "cs_test_1";

const guardar = vi.fn<(a: unknown) => { data: null; error: { code: string } | null }>(() => ({
  data: null,
  error: null,
}));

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
      // o estorno que não é do cliente final passa pela devolução de mensalidade (3470): aqui, nenhuma reserva
      brizu_devolucoes_do_plano: [],
    },
    {
      gravar: true,
      erros,
      unicas: { payment_provider_events: ["provider", "event_id"] },
      rpc: {
        brizu_aplicar_estorno: (a) => estado.aplicar!(a as Record<string, unknown>),
        brizu_registrar_estorno_do_painel: (a) => estado.doPainel!(a as Record<string, unknown>),
        brizu_guardar_email_do_pagador: (a) => guardar(a),
        brizu_registrar_contestacao: (a) => estado.registrar!(a as Record<string, unknown>),
      },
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
  // o webhook só processa o ambiente efetivo do deploy (aqui, sandbox)
  vi.stubEnv("STRIPE_ENV", "sandbox");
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
  estado.procuradasNaAssinatura = [];
  estado.doPainel = () => [
    { pagamento_id: PAG, loja_id: LOJA, situacao: "SUCCEEDED", repasse_a_refazer_cents: 0 },
  ];
  process.env.PAYMENTS_SANDBOX_WEBHOOK_SECRET = SEGREDO;
  estado.pi = pi();
  estado.retrieves = [];
  estado.refunds = new Map();
  estado.refundsDaCobranca = [];
  estado.aplicar = (a) => (a._stripe_status === "succeeded" ? "SUCCEEDED" : "PENDING");
  estado.contestacao = null;
  estado.registrar = () => [];
  montar();
});

// Aquecimento: a primeira carga da rota (e de tudo que ela puxa) custa vários segundos e, dentro do
// primeiro caso, estourava o limite de 5 s com a máquina disputada. Pagar aqui deixa cada caso medindo só a regra.
await import("@/routes/webhook/stripe");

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

describe("e-mail do pagador (comprovante por e-mail, 3273)", () => {
  const comEmail = () => sessao({ customer_details: { email: "pagou@exemplo.com" } });

  it("é guardado antes de fechar o pagamento", async () => {
    let naHora: unknown;
    guardar.mockImplementationOnce(() => {
      naHora = estado.sb!.chamadas.some(
        (c) => c.tabela === "customer_payments" && c.operacao === "update",
      );
      return { data: null, error: null };
    });
    expect((await enviar("checkout.session.completed", comEmail())).status).toBe(200);
    expect(guardar).toHaveBeenCalledWith({ _payment_id: PAG, _email: "pagou@exemplo.com" });
    expect(naHora).toBe(false);
  });

  it("falha ao guardar não segura o pagamento; a reentrega guarda de novo", async () => {
    guardar.mockReturnValueOnce({ data: null, error: { code: "57014" } });
    const primeira = await enviar("checkout.session.completed", comEmail());
    expect(primeira.status).toBeGreaterThanOrEqual(400); // não-2xx: a Stripe reenvia
    expect((await status()).status).toBe("PAID");
    expect((await enviar("checkout.session.completed", comEmail())).status).toBe(200);
    expect(guardar).toHaveBeenCalledTimes(2);
  });

  it("função ausente no banco não pede reenvio", async () => {
    guardar.mockReturnValueOnce({ data: null, error: { code: "PGRST202" } });
    expect((await enviar("checkout.session.completed", comEmail())).status).toBe(200);
    expect((await status()).status).toBe("PAID");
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

/* ------------------------------ B11.5 ----------------------------------- */

describe("B11.5 — eventos de estorno conciliam pela reserva", () => {
  const RES = "99999999-8888-4777-8666-555555555555";
  const estorno = (extra: Record<string, unknown> = {}) => ({
    id: "re_1",
    object: "refund",
    amount: 2000,
    status: "succeeded",
    payment_intent: "pi_1",
    failure_reason: null,
    metadata: { brizu_estorno: RES, brizu_pagamento: PAG },
    ...extra,
  });
  const aplicadas = () =>
    estado.sb!.chamadasRpc.filter((c) => c.nome === "brizu_aplicar_estorno").map((c) => c.args);

  it("refund.updated: aplica o estado ATUAL da Stripe, não o do evento", async () => {
    montar(linha({ status: "PAID", provider_payment_id: "pi_1" }));
    // o evento chegou velho (pending); na Stripe já está succeeded
    estado.refunds.set("re_1", estorno());
    const r = await enviar("refund.updated", estorno({ status: "pending" }));
    expect(r.status).toBe(200);
    expect(aplicadas()).toEqual([
      {
        _refund_id: RES,
        _stripe_refund_id: "re_1",
        _stripe_status: "succeeded",
        _amount_cents: 2000,
        _failure_reason: null,
        _payment_intent: "pi_1",
      },
    ]);
  });

  it("refund.failed: aplica a falha com o motivo", async () => {
    montar(linha({ status: "PARTIALLY_REFUNDED", provider_payment_id: "pi_1" }));
    estado.refunds.set(
      "re_1",
      estorno({ status: "failed", failure_reason: "lost_or_stolen_card" }),
    );
    await enviar("refund.failed", estorno());
    expect(aplicadas()[0]).toMatchObject({
      _stripe_status: "failed",
      _failure_reason: "lost_or_stolen_card",
    });
  });

  it.each(["FAILED", "CANCELED"])(
    "o estorno saiu e terminou em %s: o valor está com a plataforma, e ela é avisada uma vez",
    async (final) => {
      montar(linha({ status: "PAID", provider_payment_id: "pi_1" }));
      estado.aplicar = () => final;
      estado.refunds.set("re_1", estorno({ status: final.toLowerCase() }));
      await enviar("refund.failed", estorno());
      await enviar("refund.updated", estorno());
      // o segundo evento conflita na chave única: um alerta só fica gravado
      expect(new Set(alertas().map((a) => (a.dados as { event_id: string }).event_id)).size).toBe(
        1,
      );
      expect(alertas()[0].dados).toMatchObject({
        processing_error: "estorno_falhou_repasse_a_refazer",
      });
    },
  );

  it("charge.refunded: concilia cada estorno da cobrança", async () => {
    montar(linha({ status: "PAID", provider_payment_id: "pi_1" }));
    estado.refundsDaCobranca = [{ id: "re_1" }, { id: "re_2" }];
    estado.refunds.set("re_1", estorno());
    estado.refunds.set(
      "re_2",
      estorno({
        id: "re_2",
        amount: 500,
        metadata: { brizu_estorno: "77777777-6666-4555-8444-333333333333" },
      }),
    );
    const r = await enviar("charge.refunded", { id: "ch_1", object: "charge" });
    expect(r.status).toBe(200);
    expect(aplicadas().map((a) => (a as Record<string, unknown>)._stripe_refund_id)).toEqual([
      "re_1",
      "re_2",
    ]);
  });

  describe("feito no painel da Stripe (3311)", () => {
    const doPainel = (extra: Record<string, unknown> = {}) =>
      estorno({ id: "re_x", metadata: {}, transfer_reversal: null, ...extra });
    const registrados = () =>
      estado
        .sb!.chamadasRpc.filter((c) => c.nome === "brizu_registrar_estorno_do_painel")
        .map((c) => c.args);
    const chega = (refund: Record<string, unknown>, tipo = "refund.created") => {
      montar(linha({ status: "PAID", provider_payment_id: "pi_1" }));
      estado.refunds.set("re_x", refund);
      return enviar(tipo, { id: "re_x", object: "refund" });
    };

    const recusa = (regra: string) => {
      estado.doPainel = () => ({ data: null, error: { message: regra, code: "P0001" } });
    };

    it("registra com o estado atual, e sem reversão o repasse é zero", async () => {
      const r = await chega(doPainel());
      expect(r.status).toBe(200);
      expect(registrados()).toEqual([
        {
          _stripe_refund_id: "re_x",
          _payment_intent: "pi_1",
          _amount_cents: 2000,
          _stripe_status: "succeeded",
          _repasse_cents: 0,
          _motivo: null,
        },
      ]);
      expect(estado.opcoesDoEstorno).toEqual({ expand: ["transfer_reversal"] });
      expect(aplicadas()).toEqual([]);
      expect(alertas()).toEqual([]);
    });

    it("com reversão: o repasse é o que saiu do estabelecimento", async () => {
      await chega(doPainel({ transfer_reversal: { id: "trr_1", amount: 1500 } }));
      expect(registrados()[0]).toMatchObject({ _amount_cents: 2000, _repasse_cents: 1500 });
    });

    it("reversão sem valor legível: não supõe zero, avisa a plataforma e pede reenvio", async () => {
      recusa("REFUND_TRANSFER_MISMATCH");
      const r = await chega(doPainel({ transfer_reversal: "trr_1" }));
      expect(registrados()[0]).toMatchObject({ _repasse_cents: null });
      expect(r.status).toBe(400);
      expect(alertas()[0].dados).toMatchObject({
        event_id: "re_x:estorno_do_painel_refund_transfer_mismatch",
      });
    });

    it("falhou: alerta único da plataforma, com o que falta mandar de volta", async () => {
      estado.doPainel = () => [
        { pagamento_id: PAG, loja_id: LOJA, situacao: "FAILED", repasse_a_refazer_cents: 2000 },
      ];
      await chega(doPainel({ status: "failed" }), "refund.failed");
      await enviar("refund.updated", { id: "re_x", object: "refund" }, { id: "evt_2" });
      expect(alertas().map((a) => (a.dados as { event_id: string }).event_id)).toEqual([
        "re_x:estorno_do_painel_falhou",
        "re_x:estorno_do_painel_falhou",
      ]);
      expect(alertas()[0].dados).toMatchObject({
        shop_id: LOJA,
        raw_payload: { pagamento: PAG, repasseARefazer: 2000 },
      });
    });

    it("não cabe no que foi pago: alerta, e a Stripe não reenvia para sempre", async () => {
      recusa("REFUND_OVER_BALANCE");
      const r = await chega(doPainel());
      expect(r.status).toBe(200);
      expect(alertas()[0].dados).toMatchObject({
        processing_error: "estorno_do_painel_refund_over_balance",
      });
    });

    it("chegou antes da confirmação do pagamento: pede reenvio", async () => {
      recusa("REFUND_PAYMENT_NOT_PAID");
      expect((await chega(doPainel())).status).toBe(400);
      // e também quando o pagamento ainda não tem a cobrança anotada aqui
      estado.doPainel = () => [];
      estado.pi = pi();
      expect((await chega(doPainel())).status).toBe(400);
      expect(alertas()).toEqual([]);
    });
  });

  it("estorno que não é de cobrança do Brizu (ex.: assinatura): ignorado", async () => {
    montar(linha({ status: "PAID", provider_payment_id: "pi_1" }));
    estado.refunds.set("re_y", estorno({ id: "re_y", payment_intent: "pi_outro", metadata: {} }));
    estado.doPainel = () => [];
    estado.pi = pi({ id: "pi_outro", metadata: {} });
    const r = await enviar("refund.created", estorno({ id: "re_y" }));
    expect(r.status).toBe(200);
    expect(aplicadas()).toEqual([]);
    expect(alertas()).toEqual([]);
  });

  it("divergência de regra (outro valor): alerta e 200, sem reenvio infinito", async () => {
    montar(linha({ status: "PAID", provider_payment_id: "pi_1" }));
    estado.refunds.set("re_1", estorno());
    estado.aplicar = () => ({
      data: null,
      error: { message: "REFUND_AMOUNT_MISMATCH", code: "P0001" },
    });
    const r = await enviar("refund.updated", estorno());
    expect(r.status).toBe(200);
    expect(alertas()[0].dados).toMatchObject({
      processing_error: "estorno_refund_amount_mismatch",
    });
  });

  it("estorno de OUTRO PaymentIntent com a metadata desta reserva: alerta, nada aplicado", async () => {
    montar(linha({ status: "PAID", provider_payment_id: "pi_1" }));
    estado.refunds.set("re_1", estorno({ payment_intent: "pi_de_outra" }));
    estado.aplicar = (a) =>
      a._payment_intent === "pi_1"
        ? "SUCCEEDED"
        : { data: null, error: { message: "REFUND_PAYMENT_INTENT_MISMATCH", code: "P0001" } };
    const r = await enviar("refund.updated", estorno());
    expect(r.status).toBe(200);
    expect(alertas()[0].dados).toMatchObject({
      processing_error: "estorno_refund_payment_intent_mismatch",
    });
  });

  it("metadata com reserva fora do formato: alerta e 200, nada aplicado", async () => {
    montar(linha({ status: "PAID", provider_payment_id: "pi_1" }));
    estado.refunds.set("re_1", estorno({ metadata: { brizu_estorno: "nao-e-uuid" } }));
    const r = await enviar("refund.updated", estorno());
    expect(r.status).toBe(200);
    expect(aplicadas()).toEqual([]);
    expect(alertas()[0].dados).toMatchObject({ processing_error: "estorno_reserva_invalida" });
  });

  it("dois estornos com a mesma divergência no mesmo evento: DOIS alertas", async () => {
    montar(linha({ status: "PAID", provider_payment_id: "pi_1" }));
    estado.refundsDaCobranca = [{ id: "re_a" }, { id: "re_b" }];
    estado.refunds.set("re_a", estorno({ id: "re_a", metadata: { brizu_estorno: "x1" } }));
    estado.refunds.set("re_b", estorno({ id: "re_b", metadata: { brizu_estorno: "x2" } }));
    const r = await enviar("charge.refunded", { id: "ch_1", object: "charge" });
    expect(r.status).toBe(200);
    const ids = alertas().map((c) => (c.dados as Record<string, unknown>).event_id);
    expect(ids).toEqual([
      "evt_1:re_a:estorno_reserva_invalida",
      "evt_1:re_b:estorno_reserva_invalida",
    ]);
  });

  it("falha transitória ao aplicar: não-2xx para a Stripe reenviar", async () => {
    montar(linha({ status: "PAID", provider_payment_id: "pi_1" }));
    estado.refunds.set("re_1", estorno());
    estado.aplicar = () => ({ data: null, error: { message: "timeout" } });
    const r = await enviar("refund.updated", estorno());
    expect(r.status).not.toBe(200);
  });

  it("evento de estorno vindo de subconta: ignorado", async () => {
    montar(linha({ status: "PAID", provider_payment_id: "pi_1" }));
    estado.refunds.set("re_1", estorno());
    const r = await enviar("refund.updated", estorno(), { conta: SUB });
    expect(r.status).toBe(200);
    expect(aplicadas()).toEqual([]);
  });
});

describe("3310 — contestação de pagamento", () => {
  const contestacao = (extra: Record<string, unknown> = {}) => ({
    id: "dp_1",
    object: "dispute",
    amount: 5000,
    currency: "brl",
    charge: "ch_1",
    payment_intent: "pi_1",
    status: "needs_response",
    reason: "fraudulent",
    created: 1_765_100_000,
    evidence_details: { due_by: 1_765_900_000 },
    payment_method_details: { type: "card", card: { brand: "visa", network_reason_code: "10.4" } },
    ...extra,
  });
  const doBrizu = (situacao: string) => () => [{ pagamento_id: PAG, loja_id: LOJA, situacao }];
  const registros = () =>
    estado
      .sb!.chamadasRpc.filter((c) => c.nome === "brizu_registrar_contestacao")
      .map((c) => c.args as Record<string, unknown>);

  it.each([
    "charge.dispute.created",
    "charge.dispute.updated",
    "charge.dispute.closed",
    "charge.dispute.funds_withdrawn",
    "charge.dispute.funds_reinstated",
  ])("%s: grava a situação ATUAL da Stripe, não a do evento", async (tipo) => {
    estado.contestacao = contestacao({ status: "under_review" });
    estado.registrar = doBrizu("aberta");
    const antes = Date.now();
    const r = await enviar(tipo, contestacao());
    expect(r.status).toBe(200);
    expect(registros()).toEqual([
      {
        _stripe_dispute_id: "dp_1",
        _payment_intent: "pi_1",
        _charge: "ch_1",
        _amount_cents: 5000,
        _stripe_status: "under_review",
        _prazo: new Date(1_765_900_000 * 1000).toISOString(),
        _aberta_em: new Date(1_765_100_000 * 1000).toISOString(),
        _lida_em: expect.any(String),
      },
    ]);
    expect(Date.parse(String(registros()[0]._lida_em))).toBeGreaterThanOrEqual(antes);
    expect(estado.procuradasNaAssinatura).toEqual([]);
  });

  it("aberta: alerta interno uma vez por situação, sem motivo do banco nem dado de cartão", async () => {
    estado.contestacao = contestacao();
    estado.registrar = doBrizu("aberta");
    await enviar("charge.dispute.created", contestacao());
    await enviar("charge.dispute.funds_withdrawn", contestacao(), { id: "evt_2" });
    // o segundo evento conflita na chave única: um alerta só fica gravado
    expect(alertas().map((c) => (c.dados as { event_id: string }).event_id)).toEqual([
      "dp_1:contestacao_aberta",
      "dp_1:contestacao_aberta",
    ]);
    expect(alertas()[0].dados).toMatchObject({
      shop_id: LOJA,
      processing_error: "contestacao_aberta",
    });
    expect(JSON.stringify(alertas()[0].dados)).not.toMatch(/fraudulent|10\.4|visa/);
  });

  it("ganha: grava e não alerta", async () => {
    estado.contestacao = contestacao({ status: "won" });
    estado.registrar = doBrizu("ganha");
    expect((await enviar("charge.dispute.closed", contestacao())).status).toBe(200);
    expect(alertas()).toEqual([]);
  });

  it("sem prazo (Pix) e sem PaymentIntent: manda nulo, sem inventar data", async () => {
    estado.contestacao = contestacao({ payment_intent: null, evidence_details: { due_by: null } });
    estado.registrar = doBrizu("perdida");
    await enviar("charge.dispute.created", contestacao());
    expect(registros()[0]).toMatchObject({ _payment_intent: null, _prazo: null });
  });

  it("cobrança que não é do Brizu (ex.: assinatura): 200 e nenhum alerta", async () => {
    estado.contestacao = contestacao();
    estado.pi = pi({ metadata: {} });
    expect((await enviar("charge.dispute.created", contestacao())).status).toBe(200);
    expect(alertas()).toEqual([]);
    expect(estado.procuradasNaAssinatura).toEqual(["ch_1"]);
  });

  it("é do Brizu, mas o pagamento ainda não foi confirmado aqui: não-2xx, a Stripe reenvia", async () => {
    estado.contestacao = contestacao();
    expect((await enviar("charge.dispute.created", contestacao())).status).not.toBe(200);
    estado.registrar = () => ({ data: null, error: { message: "DISPUTE_PAYMENT_NOT_PAID" } });
    expect(
      (await enviar("charge.dispute.created", contestacao(), { id: "evt_2" })).status,
    ).not.toBe(200);
  });

  const anotadas = () =>
    estado
      .sb!.chamadasRpc.filter((c) => c.nome === "brizu_anotar_contestacao")
      .map((c) => c.args as Record<string, unknown>);

  it("anota a tarifa que o Brizu pagou e que as provas já foram; sem nenhuma das duas, não chama", async () => {
    estado.registrar = doBrizu("aberta");
    estado.contestacao = contestacao();
    await enviar("charge.dispute.created", contestacao());
    expect(anotadas()).toEqual([]);
    estado.contestacao = contestacao({
      balance_transactions: [{ fee: 1500 }, { fee: 0 }],
      evidence_details: { due_by: 1_765_900_000, submission_count: 1 },
    });
    await enviar("charge.dispute.updated", contestacao(), { id: "evt_2" });
    expect(anotadas()).toEqual([
      { _stripe_dispute_id: "dp_1", _tarifa_cents: 1500, _provas_enviadas: true },
    ]);
    // ganha com a tarifa devolvida pela Stripe: a conta volta a zero, e não fica a antiga
    estado.contestacao = contestacao({ balance_transactions: [{ fee: 1500 }, { fee: -1500 }] });
    await enviar("charge.dispute.closed", contestacao(), { id: "evt_3" });
    expect(anotadas()[1]).toMatchObject({ _tarifa_cents: 0 });
  });

  it("faltam 3 dias ou menos e nada foi enviado: avisa a plataforma. Com mais prazo ou com provas, não", async () => {
    estado.registrar = doBrizu("aberta");
    const dia = 86_400;
    const agora = Math.floor(Date.now() / 1000);
    const proximo = () =>
      alertas().filter(
        (c) =>
          (c.dados as { processing_error: string }).processing_error ===
          "contestacao_prazo_proximo",
      ).length;
    const chegar = async (
      id: string,
      evidence_details: Record<string, unknown>,
      status?: string,
    ) => {
      estado.contestacao = contestacao({ evidence_details, ...(status ? { status } : {}) });
      await enviar("charge.dispute.updated", contestacao(), { id });
      return proximo();
    };
    expect(await chegar("evt_1", { due_by: agora + 4 * dia })).toBe(0);
    expect(await chegar("evt_2", { due_by: agora + 2 * dia, submission_count: 1 })).toBe(0);
    expect(await chegar("evt_3", { due_by: agora + 2 * dia }, "under_review")).toBe(0);
    expect(await chegar("evt_4", { due_by: agora + 2 * dia, submission_count: 0 })).toBe(1);
  });

  it("evento de subconta: ignorado (na cobrança de destino a contestação é da plataforma)", async () => {
    estado.contestacao = contestacao();
    const r = await enviar("charge.dispute.created", contestacao(), { conta: SUB });
    expect(r.status).toBe(200);
    expect(registros()).toEqual([]);
  });
});
