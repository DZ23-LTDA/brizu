/**
 * Checkout de CARTÃO (Stripe) por COMPORTAMENTO (correção 11): os dois
 * caminhos — a server function da tela (createStripeCheckoutForPlan) e a API
 * REST (createStripeCheckout) — com as barreiras REAIS de
 * subscription-state.server.ts (pixEmDiaAte, assinaturaStripeEmVigor) sobre o
 * mock único do Supabase. Simulados só: a Stripe (prices.retrieve), a criação
 * da sessão (criarSessaoCartaoEPix, testada à parte) e, na tela, o
 * lojaTemPixPagavel (o caminho do Pix pendente tem teste próprio em
 * tests/unit/checkout-meios-barreira.test.ts).
 *
 * Regra de dinheiro: com Pix pago em dia, ou assinatura Stripe já em vigor,
 * nenhum caminho cria sessão nem fala com a Stripe.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STRIPE_CATALOG } from "@/data/stripe-catalog";
import { makeSupabaseMock } from "../setup/supabase-mock";
import { priceFor } from "@/lib/financeiro/billing/catalog";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  userAgent: "Mozilla/5.0",
  precoStripe: null as null | Record<string, unknown>,
  erroStripe: null as null | Record<string, unknown>,
  retrieve: vi.fn(),
  criarSessao: vi.fn(),
  expirar: vi.fn(),
  // tela: null = lojaTemPixPagavel real; senão o valor (ou "erro")
  pixPagavel: null as null | boolean | "erro",
  // correção 2c: o serviço único confere a dona com supabaseAdmin
  dono: true as boolean | "erro",
}));

// posse pela mesma RPC do serviço (is_shop_primary_owner): dona = DONO na LOJA
const posse = (a: unknown) => {
  if (estado.dono === "erro") return { data: null, error: { message: "banco fora" } };
  const { _shop_id, _user_id } = a as { _shop_id: string; _user_id: string };
  return (
    estado.dono && _user_id === "dono-1" && _shop_id === "3a674076-695b-4c1c-8350-96920ad25824"
  );
};

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    let middlewares: unknown[] = [];
    const b = {
      middleware: (m: unknown[]) => {
        middlewares = m;
        return b;
      },
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler: (h: (a: { data: unknown; context: unknown }) => unknown) =>
        Object.assign(
          async (a: { data: unknown; context: unknown }) =>
            h({ data: validar(a.data), context: a.context }),
          { middlewares },
        ),
    };
    return b;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () =>
    new Request("https://brizu.test/_serverFn", { headers: { "user-agent": estado.userAgent } }),
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/financeiro/stripe.server", () => ({
  ambienteStripe: () => "sandbox",
  origemDoCheckout: () => "https://brizu.test",
  createStripeClient: () => ({
    checkout: { sessions: { expire: (id: string) => estado.expirar(id) } },
    prices: {
      retrieve: async (id: string) => {
        estado.retrieve(id);
        if (estado.erroStripe) throw Object.assign(new Error("stripe"), estado.erroStripe);
        return estado.precoStripe;
      },
    },
  }),
}));
vi.mock("@/lib/financeiro/billing/pix-automatico.server", () => ({
  criarSessaoCartaoEPix: (...a: unknown[]) => estado.criarSessao(...a),
}));
vi.mock("@/lib/financeiro/billing.server", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/financeiro/billing.server")>();
  return {
    ...real,
    lojaTemPixPagavel: async (shopId: string) => {
      if (estado.pixPagavel === null) return real.lojaTemPixPagavel(shopId);
      if (estado.pixPagavel === "erro") throw new Error("pix_indisponivel");
      return estado.pixPagavel;
    },
  };
});

import { createStripeCheckoutForPlan } from "@/lib/financeiro/stripe-checkout.functions";
import { createStripeCheckout } from "@/lib/financeiro/billing.server";
import { primeiraCobranca } from "@/lib/financeiro/billing/checkout-do-plano.server";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const DONO = "dono-1";
const PRECO = priceFor("pro", "monthly");

type Fn = (a: { data: unknown; context: unknown }) => Promise<Record<string, unknown>>;
const tela = (o: { dono?: boolean; data?: Record<string, unknown> } = {}) => {
  estado.dono = o.dono ?? true;
  return (createStripeCheckoutForPlan as unknown as Fn)({
    data: { plan: "pro", cycle: "monthly", shop_id: LOJA, ...o.data },
    context: {
      userId: DONO,
      supabase: makeSupabaseMock({}, { rpc: { is_shop_primary_owner: () => o.dono ?? true } }),
    },
  });
};
const api = () => createStripeCheckout(LOJA, "pro_monthly", DONO);

type Fixtures = { loja?: Record<string, unknown>; assinaturas?: Array<Record<string, unknown>> };
function montar(o: Fixtures = {}, pixCobre = false) {
  estado.sb = makeSupabaseMock(
    {
      shops: [
        {
          id: LOJA,
          owner_id: DONO,
          plan: "free",
          plan_status: "trialing",
          plan_expires_at: null,
          plan_origem: null,
          ...o.loja,
        },
      ],
      stripe_subscriptions: o.assinaturas ?? [],
      pix_charges: [],
    },
    { rpc: { brizu_pix_cobre_hoje: () => pixCobre, is_shop_primary_owner: posse } },
  );
}

beforeEach(() => {
  estado.dono = true;
  vi.stubEnv("CHECKOUT_GATEWAY", "stripe");
  estado.userAgent = "Mozilla/5.0";
  estado.erroStripe = null;
  estado.pixPagavel = null;
  estado.precoStripe = {
    id: PRECO.priceId,
    active: true,
    currency: "brl",
    unit_amount: PRECO.amountCents,
    product: STRIPE_CATALOG.pro.productId,
    type: "recurring",
    recurring: { interval: "month", interval_count: 1 },
  };
  estado.retrieve.mockReset();
  estado.expirar.mockReset().mockResolvedValue({});
  estado.criarSessao.mockReset().mockResolvedValue({
    tipo: "ok",
    url: "https://checkout.stripe.test/s",
    id: "cs_1",
  });
  montar();
});
afterEach(() => vi.unstubAllEnvs());

const PIX_EM_DIA: Fixtures = {
  loja: {
    plan: "pro",
    plan_status: "active",
    plan_expires_at: "2099-03-10T15:00:00.000Z",
    plan_origem: "woovi",
  },
};
const EM_40_DIAS = new Date(Date.now() + 40 * 86_400_000).toISOString();
/** Loja que mudou de dona com o Pro pago pela anterior até daqui a 40 dias. */
const TROCOU_DE_DONA = (loja = {}, assinatura = {}): Fixtures => ({
  loja: {
    plan: "pro",
    plan_status: "active",
    plan_expires_at: EM_40_DIAS,
    plan_origem: "stripe",
    ...loja,
  },
  assinaturas: [
    {
      id: "s1",
      shop_id: LOJA,
      environment: "sandbox",
      status: "active",
      user_id: "anterior",
      cancel_at_period_end: true,
      price_id: PRECO.priceId,
      current_period_end: EM_40_DIAS,
      ...assinatura,
    },
  ],
});
const JA_ASSINA: Fixtures = {
  assinaturas: [{ id: "s1", shop_id: LOJA, environment: "sandbox", status: "active" }],
};

describe("primeira cobrança da nova dona", () => {
  const agora = Date.parse("2026-12-25T10:20:00Z");
  const em = (iso: string) =>
    new Date(primeiraCobranca(new Date(iso), agora) * 1000).toISOString().slice(0, 16);
  it("no fim do período pago; faltando menos de 48 h, o mínimo que a Stripe aceita", () => {
    expect(em("2027-01-20T15:00:00Z")).toBe("2027-01-20T15:00");
    expect(em("2027-01-20T15:00:01Z")).toBe("2027-01-20T16:00");
    expect(em("2026-12-25T12:00:00Z")).toBe("2026-12-27T12:00");
  });
});

describe.each([
  ["tela (server function)", "tela"],
  ["API REST", "api"],
] as const)("checkout de cartão — %s", (_nome, caminho) => {
  const chamar = () => (caminho === "tela" ? tela() : api());

  it("sem barreira: cria a sessão com o preço do catálogo e a loja/usuário na metadata", async () => {
    const r = await chamar();
    expect(r).toMatchObject(
      caminho === "tela"
        ? { url: "https://checkout.stripe.test/s" }
        : {
            checkoutUrl: "https://checkout.stripe.test/s",
          },
    );
    expect(estado.retrieve).toHaveBeenCalledWith(PRECO.priceId);
    const [, sessao] = estado.criarSessao.mock.calls[0]!;
    expect(sessao).toMatchObject({
      mode: "subscription",
      line_items: [{ price: PRECO.priceId, quantity: 1 }],
      client_reference_id: DONO,
      metadata: { userId: DONO, shop_id: LOJA, plan: "pro", price_id: PRECO.priceId },
      subscription_data: { metadata: { shop_id: LOJA, userId: DONO } },
    });
    // TEC-11: a tela de retorno recebe a loja e o id da sessão para conferir
    expect(String((sessao as { success_url: string }).success_url)).toMatch(
      /\/app\/pagamento\/sucesso\?loja=[0-9a-f-]+&sessao=\{CHECKOUT_SESSION_ID\}$/,
    );
  });

  it.each([
    ["expirou", undefined],
    ["a Stripe não respondeu ao expirar", new Error("fora")],
  ])(
    "deixou de ser a dona enquanto a sessão era criada (%s): não recebe o link",
    async (_n, erro) => {
      if (erro) estado.expirar.mockRejectedValue(erro);
      estado.criarSessao.mockImplementation(async () => {
        estado.dono = false;
        return { tipo: "ok", url: "https://checkout.stripe.test/s", id: "cs_1" };
      });
      const r = await chamar().catch((e: Error) => e.message);
      expect(JSON.stringify(r)).not.toContain("checkout.stripe.test");
      expect(estado.expirar).toHaveBeenCalledExactlyOnceWith("cs_1");
    },
  );

  it("não deu para conferir a posse depois de criar: não entrega o link e deixa tentar de novo", async () => {
    estado.criarSessao.mockImplementation(async () => {
      estado.dono = "erro";
      return { tipo: "ok", url: "https://checkout.stripe.test/s", id: "cs_1" };
    });
    const r = await chamar().catch((e: Error) => e.message);
    expect(JSON.stringify(r)).not.toContain("checkout.stripe.test");
    expect(estado.expirar).not.toHaveBeenCalled();
  });

  it("Pix pago em dia: não fala com a Stripe nem cria sessão", async () => {
    montar(PIX_EM_DIA, true);
    if (caminho === "tela") {
      const r = await tela();
      expect(r).toMatchObject({ url: null, falha: null });
      expect(String(r.aviso)).toContain("Seu plano pago por Pix vale até 10/03/2099");
    } else {
      await expect(api()).rejects.toThrow("PIX_EM_DIA");
    }
    expect(estado.retrieve).not.toHaveBeenCalled();
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });

  it("nova dona, mesmo plano: assina com a primeira cobrança no fim do período já pago, só no cartão", async () => {
    montar(TROCOU_DE_DONA());
    await chamar();
    const [, sessao, pix] = estado.criarSessao.mock.calls[0]!;
    const { trial_end: fim } = (sessao as { subscription_data: { trial_end: number } })
      .subscription_data;
    const folga = fim * 1000 - Date.parse(EM_40_DIAS);
    expect(folga).toBeGreaterThanOrEqual(0);
    expect(folga).toBeLessThan(3_600_000);
    expect(pix).toBeNull();
  });

  it("ataque: plano mais caro não sai de graça pelo período que a anterior pagou no mais barato", async () => {
    // mesmo que a loja esteja no Pro por uma concessão
    montar(TROCOU_DE_DONA({}, { price_id: "starter_monthly" }));
    await chamar();
    const [, sessao, pix] = estado.criarSessao.mock.calls[0]!;
    expect((sessao as { subscription_data: object }).subscription_data).not.toHaveProperty(
      "trial_end",
    );
    expect(pix).not.toBeNull();
  });

  it("loja com concessão longa: a primeira cobrança é no fim do período pago, não no fim da concessão", async () => {
    montar(TROCOU_DE_DONA({ plan_origem: "manual", plan_expires_at: "2099-01-01T00:00:00Z" }));
    await chamar();
    const [, sessao] = estado.criarSessao.mock.calls[0]!;
    const { trial_end: fim } = (sessao as { subscription_data: { trial_end: number } })
      .subscription_data;
    expect(fim * 1000 - Date.parse(EM_40_DIAS)).toBeLessThan(3_600_000);
  });

  it("período da anterior já vencido no espelho: cobra na hora, sem adiar", async () => {
    montar(TROCOU_DE_DONA({}, { current_period_end: "2020-01-01T00:00:00Z" }));
    await chamar();
    const [, sessao] = estado.criarSessao.mock.calls[0]!;
    expect((sessao as { subscription_data: object }).subscription_data).not.toHaveProperty(
      "trial_end",
    );
  });

  it.each([
    ["ainda vai renovar", { cancel_at_period_end: false }],
    ["está em atraso", { status: "past_due" }],
    ["é da própria dona", { user_id: DONO }],
  ])("a assinatura %s: não abre outra", async (_n, assinatura) => {
    montar(TROCOU_DE_DONA({}, assinatura));
    await chamar().catch(() => undefined);
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });

  it("Pix registrado como origem mas sem cobrir hoje: não barra (o cartão segue)", async () => {
    montar(PIX_EM_DIA, false);
    await chamar();
    expect(estado.criarSessao).toHaveBeenCalledTimes(1);
  });

  it("assinatura Stripe já em vigor (neste ambiente): não cria uma segunda", async () => {
    montar(JA_ASSINA);
    if (caminho === "tela") {
      expect(await tela()).toMatchObject({ url: null, falha: "ja_assinado" });
    } else {
      await expect(api()).rejects.toThrow("CHECKOUT_JA_ASSINADO");
    }
    expect(estado.retrieve).not.toHaveBeenCalled();
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });

  it("assinatura de OUTRO ambiente não barra (teste não bloqueia produção)", async () => {
    montar({ assinaturas: [{ id: "s1", shop_id: LOJA, environment: "live", status: "active" }] });
    await chamar();
    expect(estado.criarSessao).toHaveBeenCalledTimes(1);
  });

  it("só Stripe (2026-11-27): CHECKOUT_GATEWAY=woovi não desliga mais a Stripe", async () => {
    vi.stubEnv("CHECKOUT_GATEWAY", "woovi");
    if (caminho === "tela") {
      expect(await tela()).not.toMatchObject({ falha: "indisponivel" });
    } else {
      await expect(api()).resolves.toBeTruthy();
    }
    expect(estado.criarSessao).toHaveBeenCalledTimes(1);
  });

  it("preço inativo, de outro id ou com valor diferente do anunciado: bloqueia (não cobra)", async () => {
    for (const preco of [
      { ...estado.precoStripe, active: false },
      { ...estado.precoStripe, id: "price_outro" },
      { ...estado.precoStripe, unit_amount: PRECO.amountCents + 100 },
      { ...estado.precoStripe, currency: "usd" },
      // TEC-13: mesmo valor, mas de outro produto ou de outra recorrência
      { ...estado.precoStripe, product: STRIPE_CATALOG.starter.productId },
      { ...estado.precoStripe, recurring: { interval: "month", interval_count: 6 } },
      { ...estado.precoStripe, recurring: { interval: "year", interval_count: 1 } },
      { ...estado.precoStripe, type: "one_time", recurring: null },
    ]) {
      estado.precoStripe = preco;
      await expect(chamar(), JSON.stringify(preco)).rejects.toThrow();
    }
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });

  // correção 2c (decisão d): queda da Stripe antes da sessão (conexão, 5xx) ou
  // limite é "tentar de novo"; só a FALTA de chave é "indisponível"
  it("Stripe fora do ar ou no limite antes da sessão: tentar de novo", async () => {
    for (const erro of [
      { type: "StripeConnectionError" },
      { type: "StripeAPIError", statusCode: 502 },
      { type: "StripeRateLimitError" },
    ]) {
      estado.erroStripe = erro;
      if (caminho === "tela") expect(await tela()).toMatchObject({ falha: "tentar_de_novo" });
      else await expect(api()).rejects.toThrow("CHECKOUT_TENTAR_DE_NOVO");
    }
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });

  it("erro 4xx da Stripe (parâmetro inválido) é configuração errada, não 'tentar de novo'", async () => {
    estado.erroStripe = { type: "StripeInvalidRequestError", statusCode: 400 };
    await expect(chamar()).rejects.toThrow("STRIPE_CONFIG_INVALID");
    estado.erroStripe = { type: "StripeAPIError", statusCode: 400 };
    await expect(chamar()).rejects.toThrow("STRIPE_CONFIG_INVALID");
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });

  it("só a falta de chave da Stripe vira 'indisponível'", async () => {
    estado.erroStripe = { name: "ErroConfigStripe", code: "STRIPE_NOT_CONFIGURED" };
    if (caminho === "tela") expect(await tela()).toMatchObject({ falha: "indisponivel" });
    else await expect(api()).rejects.toThrow("STRIPE_NOT_CONFIGURED");
    // chave de outro ambiente / malformada: configuração errada, erro real
    estado.erroStripe = { name: "ErroConfigStripe", code: "STRIPE_KEY_ENV_MISMATCH" };
    await expect(chamar()).rejects.toThrow("STRIPE_CONFIG_INVALID");
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });

  it("credencial recusada pela Stripe é erro real (não vira 'indisponível')", async () => {
    estado.erroStripe = { type: "StripeAuthenticationError" };
    await expect(chamar()).rejects.toThrow();
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });

  it("falha ao consultar assinaturas: não cria sessão (falha fechada)", async () => {
    estado.sb = makeSupabaseMock(
      { shops: [], pix_charges: [] },
      {
        erros: { "stripe_subscriptions.select": { message: "fora" } },
        rpc: { brizu_pix_cobre_hoje: () => false, is_shop_primary_owner: posse },
      },
    );
    if (caminho === "tela") expect(await tela()).toMatchObject({ falha: "tentar_de_novo" });
    else await expect(api()).rejects.toThrow();
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });
});

describe("checkout de cartão — só na tela", () => {
  it("falha ao conferir a dona: tentar de novo (não 'proibido', não cobra)", async () => {
    montar();
    estado.dono = "erro";
    expect(
      await (createStripeCheckoutForPlan as unknown as Fn)({
        data: { plan: "pro", cycle: "monthly", shop_id: LOJA },
        context: { userId: DONO, supabase: makeSupabaseMock({}) },
      }),
    ).toMatchObject({ falha: "tentar_de_novo" });
    await expect(api()).rejects.toThrow("CHECKOUT_TENTAR_DE_NOVO");
    expect(estado.retrieve).not.toHaveBeenCalled();
  });

  it("quem não é dono da loja não abre checkout para ela", async () => {
    await expect(tela({ dono: false })).rejects.toThrow("forbidden");
    expect(estado.retrieve).not.toHaveBeenCalled();
  });

  it("dentro do app nativo não vende plano (regra das lojas)", async () => {
    const { MARCA_APP_NATIVO } = await import("@/lib/infra/app-nativo");
    estado.userAgent = `Mozilla/5.0 ${MARCA_APP_NATIVO}`;
    expect(await tela()).toMatchObject({ url: null, falha: "indisponivel" });
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });

  it("Pix (Woovi) ainda pagável: aguarda o pagamento; erro ao conferir: tentar de novo", async () => {
    estado.pixPagavel = true;
    expect(await tela()).toMatchObject({ url: null, falha: "aguardando_pagamento" });
    estado.pixPagavel = "erro";
    expect(await tela()).toMatchObject({ url: null, falha: "tentar_de_novo" });
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });

  it("Pix em dia sem prazo: aviso próprio", async () => {
    montar({ loja: { ...PIX_EM_DIA.loja, plan_expires_at: null } }, true);
    expect(String((await tela()).aviso)).toContain(
      "A nova assinatura fica disponível quando ele terminar",
    );
  });

  it("banco da intenção fora ao criar a sessão: tentar de novo", async () => {
    estado.criarSessao.mockRejectedValue(new Error("CHECKOUT_INTENCAO_INDISPONIVEL"));
    expect(await tela()).toMatchObject({ url: null, falha: "tentar_de_novo" });
  });

  it("registra o middleware de sessão", async () => {
    const { requireSupabaseAuth } = await import("@/integrations/supabase/auth-middleware");
    expect(
      (createStripeCheckoutForPlan as unknown as { middlewares: unknown[] }).middlewares,
    ).toContain(requireSupabaseAuth);
  });
});

describe("checkout de cartão — só na API", () => {
  it("resultado da sessão vira o erro certo (resposta perdida, já assinado, aguardando)", async () => {
    for (const [tipo, erro] of [
      ["ambigua", "CHECKOUT_RESPOSTA_PERDIDA"],
      ["tentar_de_novo", "CHECKOUT_TENTAR_DE_NOVO"],
      ["ja_assinado", "CHECKOUT_JA_ASSINADO"],
      // correção 2c: "indisponivel" da sessão é assinatura anterior ainda não
      // encerrada na Stripe (passa sozinho), não falta de chave
      ["indisponivel", "CHECKOUT_TENTAR_DE_NOVO"],
      ["aguardando_pagamento", "CHECKOUT_AGUARDANDO_PAGAMENTO"],
    ] as const) {
      estado.criarSessao.mockResolvedValueOnce({ tipo });
      await expect(api(), tipo).rejects.toThrow(erro);
    }
  });

  it("preço que não existe na Stripe: PRICE_NOT_FOUND nos dois caminhos", async () => {
    estado.erroStripe = { code: "resource_missing" };
    await expect(api()).rejects.toThrow("PRICE_NOT_FOUND");
    await expect(tela()).rejects.toThrow("PRICE_NOT_FOUND");
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });
});
