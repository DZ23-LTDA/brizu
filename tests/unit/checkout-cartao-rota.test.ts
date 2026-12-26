/**
 * Rota REST POST /api/shops/:shopId/billing/stripe/checkout por COMPORTAMENTO
 * (correção 11): auth-api.server.ts REAL inteiro (sessão, dono, withApiError,
 * withIdempotency) e o serviço REAL createStripeCheckout com as barreiras reais
 * de Pix em dia e assinatura em vigor. Simulados só a borda: o createClient do
 * Supabase (token → usuário, posse por loja), a Stripe (prices.retrieve) e a
 * criação da sessão (criarSessaoCartaoEPix, testada à parte).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { STRIPE_CATALOG } from "@/data/stripe-catalog";
import { makeSupabaseMock } from "../setup/supabase-mock";
import { priceFor } from "@/lib/financeiro/billing/catalog";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  tokens: {} as Record<string, string>,
  posse: {} as Record<string, string[]>,
  precoStripe: null as null | Record<string, unknown>,
  erroStripe: null as null | Record<string, unknown>,
  retrieve: vi.fn(),
  criarSessao: vi.fn(),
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
vi.mock("@/lib/financeiro/stripe.server", () => ({
  ambienteStripe: () => "sandbox",
  origemDoCheckout: () => "https://brizu.test",
  createStripeClient: () => ({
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
vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const real = await importOriginal<typeof import("@supabase/supabase-js")>();
  const { makeSupabaseMock } = await import("../setup/supabase-mock");
  return {
    ...real,
    createClient: () => ({
      auth: {
        getClaims: async (token: string) =>
          estado.tokens[token]
            ? { data: { claims: { sub: estado.tokens[token] } }, error: null }
            : { data: null, error: { message: "invalid JWT" } },
      },
      rpc: makeSupabaseMock(
        {},
        {
          rpc: {
            is_shop_primary_owner: (a) => {
              const { _shop_id, _user_id } = a as { _shop_id: string; _user_id: string };
              return (estado.posse[_user_id] ?? []).includes(_shop_id);
            },
          },
        },
      ).rpc,
    }),
  };
});

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const LOJA_B = "9b1f0c2e-4d5a-4b6c-8d7e-0f1a2b3c4d5e";
const PRECO = priceFor("pro", "monthly");

type Handler = (a: { request: Request; params: { shopId: string } }) => Promise<Response>;
let pedido = 0;
async function postar(
  o: {
    loja?: string;
    token?: string | null;
    chave?: string | null;
    ua?: string;
    corpo?: unknown;
  } = {},
) {
  const loja = o.loja ?? LOJA;
  const token = o.token === undefined ? "h.p.token-dono-a" : o.token;
  const chave = o.chave === undefined ? `pedido-${++pedido}` : o.chave;
  const { Route } = await import("@/routes/api/shops/$shopId/billing/stripe/checkout");
  const POST = (Route as unknown as { options: { server: { handlers: Record<string, Handler> } } })
    .options.server.handlers.POST!;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (chave) headers["idempotency-key"] = chave;
  if (o.ua) headers["user-agent"] = o.ua;
  return POST({
    request: new Request(`https://brizu.test/api/shops/${loja}/billing/stripe/checkout`, {
      method: "POST",
      headers,
      body: JSON.stringify(o.corpo ?? { planCode: "pro_monthly" }),
    }),
    params: { shopId: loja },
  });
}

function montar(loja: Record<string, unknown> = {}, pixCobre = false, assinaturas: unknown[] = []) {
  estado.sb = makeSupabaseMock(
    {
      idempotency_keys: [],
      shops: [
        {
          id: LOJA,
          plan: "free",
          plan_status: "trialing",
          plan_expires_at: null,
          plan_origem: null,
          ...loja,
        },
      ],
      stripe_subscriptions: assinaturas as Array<Record<string, unknown>>,
      pix_charges: [],
    },
    {
      gravar: true,
      unicas: { idempotency_keys: ["key"] },
      rpc: {
        brizu_pix_cobre_hoje: () => pixCobre,
        // correção 2c: o serviço único confere a dona de novo, pelo supabaseAdmin
        is_shop_primary_owner: (a) => {
          const { _shop_id, _user_id } = a as { _shop_id: string; _user_id: string };
          return (estado.posse[_user_id] ?? []).includes(_shop_id);
        },
      },
    },
  );
}
const chaves = () =>
  (estado.sb!.tabelas.idempotency_keys ?? []).map((l) => [l.key, l.response_status ?? null]);

beforeAll(async () => {
  await import("@/routes/api/shops/$shopId/billing/stripe/checkout");
}, 60_000);

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://supabase.test");
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "chave-publica-de-teste");
  vi.stubEnv("CHECKOUT_GATEWAY", "stripe");
  estado.tokens = { "h.p.token-dono-a": "dono-a", "h.p.token-dono-b": "dono-b" };
  estado.posse = { "dono-a": [LOJA], "dono-b": [LOJA_B] };
  estado.erroStripe = null;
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
  estado.criarSessao.mockReset().mockResolvedValue({
    tipo: "ok",
    url: "https://checkout.stripe.test/s",
    id: "cs_1",
  });
  montar();
});
afterEach(() => vi.unstubAllEnvs());

describe("checkout REST: sessão e dono reais", () => {
  it("o dono abre o checkout da própria loja, com o próprio usuário", async () => {
    const r = await postar();
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({
      ok: true,
      data: { checkoutUrl: "https://checkout.stripe.test/s" },
    });
    const [, sessao] = estado.criarSessao.mock.calls[0]!;
    expect(sessao).toMatchObject({
      client_reference_id: "dono-a",
      metadata: { shop_id: LOJA, userId: "dono-a" },
    });
  });

  it("sem sessão ou com token forjado: 401, sem falar com a Stripe", async () => {
    expect((await postar({ token: null })).status).toBe(401);
    expect((await postar({ token: "h.p.forjado" })).status).toBe(401);
    expect(estado.retrieve).not.toHaveBeenCalled();
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });

  it("dono de OUTRA loja não abre checkout para esta: 403, sem Stripe nem chave gravada", async () => {
    const r = await postar({ token: "h.p.token-dono-b" });
    expect(r.status).toBe(403);
    expect(estado.retrieve).not.toHaveBeenCalled();
    expect(estado.criarSessao).not.toHaveBeenCalled();
    expect(chaves()).toEqual([]);
  });

  it("dentro do app nativo: 403 antes até da sessão (regra das lojas)", async () => {
    const { MARCA_APP_NATIVO } = await import("@/lib/infra/app-nativo");
    const r = await postar({ ua: `Mozilla/5.0 ${MARCA_APP_NATIVO}` });
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ error: { code: "PURCHASE_UNAVAILABLE_IN_APP" } });
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });

  it("sem chave de idempotência ou com plano inválido: 400 e nada criado", async () => {
    expect((await postar({ chave: null })).status).toBe(400);
    expect((await postar({ corpo: {} })).status).toBe(400);
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });

  it("repetir a mesma chave devolve o checkout gravado sem criar outra sessão", async () => {
    const a = await postar({ chave: "um-clique" });
    const corpo = await a.json();
    const b = await postar({ chave: "um-clique" });
    expect(await b.json()).toEqual(corpo);
    expect(estado.criarSessao).toHaveBeenCalledTimes(1);
  });

  // Achado por este teste e corrigido no src: o plano entra no escopo da chave.
  it("a mesma chave com OUTRO plano não devolve o checkout do primeiro", async () => {
    expect(
      (await postar({ chave: "troca-plano", corpo: { planCode: "pro_monthly" } })).status,
    ).toBe(200);
    estado.criarSessao.mockResolvedValue({
      tipo: "ok",
      url: "https://checkout.stripe.test/outro",
      id: "cs_2",
    });
    const anual = priceFor("pro", "annual");
    estado.precoStripe = {
      id: anual.priceId,
      active: true,
      currency: "brl",
      unit_amount: anual.amountCents,
      product: STRIPE_CATALOG.pro.productId,
      type: "recurring",
      recurring: { interval: "year", interval_count: 1 },
    };
    const outro = await postar({ chave: "troca-plano", corpo: { planCode: "pro_yearly" } });
    const corpo = await outro.json();
    // o plano faz parte da chave: abre o checkout do plano pedido, nunca o antigo
    expect(outro.status).toBe(200);
    expect(corpo?.data?.checkoutUrl).toBe("https://checkout.stripe.test/outro");
    expect(estado.criarSessao).toHaveBeenCalledTimes(2);
  });

  it("chave gravada antes da mudança de escopo (sem o plano): 409 e nenhum checkout novo", async () => {
    estado.sb!.tabelas.idempotency_keys!.push({
      key: `billing:checkout:${LOJA}:chave-antiga`,
      scope: `billing:checkout:${LOJA}`,
      response_status: 200,
      response_body: { ok: true, data: { checkoutUrl: "https://checkout.stripe.test/antigo" } },
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    });
    const r = await postar({ chave: "chave-antiga" });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: { message: "idempotency_key_reused" } });
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });

  it("chave antiga EXPIRADA ou abandonada (sem resposta) não bloqueia: abre o checkout", async () => {
    estado.sb!.tabelas.idempotency_keys!.push(
      {
        key: `billing:checkout:${LOJA}:expirada`,
        scope: `billing:checkout:${LOJA}`,
        response_status: 200,
        response_body: { ok: true },
        expires_at: new Date(Date.now() - 60_000).toISOString(),
      },
      {
        key: `billing:checkout:${LOJA}:abandonada`,
        scope: `billing:checkout:${LOJA}`,
        response_status: null,
        response_body: null,
        expires_at: new Date(Date.now() - 60_000).toISOString(),
      },
    );
    expect((await postar({ chave: "expirada" })).status).toBe(200);
    expect((await postar({ chave: "abandonada" })).status).toBe(200);
  });
});

describe("checkout REST: barreiras de dinheiro pela rota", () => {
  it("Pix pago em dia: 409 pix_em_dia, sem Stripe", async () => {
    montar(
      {
        plan: "pro",
        plan_status: "active",
        plan_expires_at: "2099-01-01T00:00:00Z",
        plan_origem: "woovi",
      },
      true,
    );
    const r = await postar();
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: { message: "pix_em_dia" } });
    expect(estado.retrieve).not.toHaveBeenCalled();
  });

  it("já assina na Stripe: 409 already_subscribed, sem segunda sessão", async () => {
    montar({}, false, [{ id: "s1", shop_id: LOJA, environment: "sandbox", status: "active" }]);
    const r = await postar();
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: { message: "already_subscribed" } });
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });

  it("valor da Stripe diferente do anunciado: 409 price_mismatch, sem sessão", async () => {
    estado.precoStripe = { ...estado.precoStripe, unit_amount: PRECO.amountCents + 1 };
    const r = await postar();
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: { message: "price_mismatch" } });
    expect(estado.criarSessao).not.toHaveBeenCalled();
  });

  it("resposta da sessão perdida: 503 transitório (a mesma chave tenta de novo)", async () => {
    estado.criarSessao.mockResolvedValueOnce({ tipo: "ambigua" });
    expect((await postar({ chave: "perdida" })).status).toBe(503);
    expect(chaves().filter(([, s]) => s != null)).toEqual([]);
    expect((await postar({ chave: "perdida" })).status).toBe(200);
    expect(estado.criarSessao).toHaveBeenCalledTimes(2);
  });

  it("só Stripe (2026-11-27): CHECKOUT_GATEWAY=woovi não desliga mais a Stripe", async () => {
    vi.stubEnv("CHECKOUT_GATEWAY", "woovi");
    expect((await postar({ chave: "so-stripe" })).status).toBe(200);
  });

  // Achado por este teste e corrigido no src (df0b8b3): estado que muda não fica gravado na chave.
  it("depois que o Pix vence, repetir a mesma chave abre o checkout", async () => {
    montar(
      {
        plan: "pro",
        plan_status: "active",
        plan_expires_at: "2099-01-01T00:00:00Z",
        plan_origem: "woovi",
      },
      true,
    );
    expect((await postar({ chave: "pix-vence" })).status).toBe(409);
    // o Pix venceu: a loja não está mais em dia (mesmas chaves de idempotência)
    const guardadas = estado.sb!.tabelas.idempotency_keys;
    montar();
    estado.sb!.tabelas.idempotency_keys = guardadas;
    expect((await postar({ chave: "pix-vence" })).status).toBe(200);
  });

  // Achado por este teste e corrigido no src (df0b8b3): estado que muda não fica gravado na chave.
  it("depois de cancelar a assinatura, repetir a mesma chave abre o checkout", async () => {
    montar({}, false, [{ id: "s1", shop_id: LOJA, environment: "sandbox", status: "active" }]);
    expect((await postar({ chave: "cancela-depois" })).status).toBe(409);
    const guardadas = estado.sb!.tabelas.idempotency_keys;
    // assinatura cancelada (mesmas chaves de idempotência)
    montar({}, false, [{ id: "s1", shop_id: LOJA, environment: "sandbox", status: "canceled" }]);
    estado.sb!.tabelas.idempotency_keys = guardadas;
    expect((await postar({ chave: "cancela-depois" })).status).toBe(200);
  });

  // Achado por este teste e corrigido no src (df0b8b3): estado que muda não fica gravado na chave.
  it("depois de cadastrar o preço, repetir a mesma chave abre o checkout", async () => {
    // correção 2c: preço inexistente = configuração errada (500, o mesmo da
    // tela), passageira na idempotência
    estado.erroStripe = { code: "resource_missing" };
    const r = await postar({ chave: "preco-depois" });
    expect(r.status).toBe(500);
    estado.erroStripe = null;
    expect((await postar({ chave: "preco-depois" })).status).toBe(200);
  });
});

// Correção 2c: o contrato (src/lib/contracts/billing.contract.ts) lista
// EXATAMENTE os códigos que a rota devolve. A rota é chamada em cada cenário e
// o código tem de estar no contrato; e todo `code: "..."` escrito na rota
// também. Código novo sem atualizar o contrato quebra aqui.
describe("checkout REST: códigos de erro = contrato", () => {
  const contrato = async () => {
    const { STRIPE_ENDPOINTS } = await import("@/lib/contracts/billing.contract");
    const e = STRIPE_ENDPOINTS.find(
      (x) => x.method === "POST" && x.pathProposed === "/api/shops/:shopId/billing/stripe/checkout",
    );
    expect(e, "endpoint no contrato").toBeTruthy();
    return new Set(e!.errorStates);
  };
  const codigo = async (r: Response) =>
    ((await r.json()) as { error?: { code?: string } }).error?.code;

  it("cada cenário de erro devolve um código do contrato", async () => {
    const lista = await contrato();
    const vistos = new Map<string, number>();
    const conferir = async (nome: string, r: Response) => {
      expect(r.status, nome).toBeGreaterThanOrEqual(400);
      const c = await codigo(r);
      expect(c, `${nome}: código ${c} fora do contrato`).toBeTruthy();
      expect(lista.has(c!), `${nome}: código ${c} fora do contrato`).toBe(true);
      vistos.set(c!, r.status);
    };

    await conferir("sem sessão", await postar({ token: null }));
    await conferir("dona de outra loja", await postar({ token: "h.p.token-dono-b" }));
    const { MARCA_APP_NATIVO } = await import("@/lib/infra/app-nativo");
    await conferir("app nativo", await postar({ ua: `Mozilla/5.0 ${MARCA_APP_NATIVO}` }));
    await conferir("sem Idempotency-Key", await postar({ chave: null }));
    await conferir("plano inválido", await postar({ corpo: { planCode: "ouro_vitalicio" } }));

    const erroStripe = async (nome: string, erro: Record<string, unknown>) => {
      estado.erroStripe = erro;
      await conferir(nome, await postar());
      estado.erroStripe = null;
    };
    await erroStripe("sem chave da Stripe", {
      name: "ErroConfigStripe",
      code: "STRIPE_NOT_CONFIGURED",
    });
    await erroStripe("chave de outro ambiente", {
      name: "ErroConfigStripe",
      code: "STRIPE_KEY_ENV_MISMATCH",
    });
    await erroStripe("credencial recusada", { type: "StripeAuthenticationError" });
    await erroStripe("preço não cadastrado", { code: "resource_missing" });
    await erroStripe("Stripe fora do ar", { type: "StripeConnectionError" });

    estado.precoStripe = { ...estado.precoStripe, unit_amount: 1 };
    await conferir("valor divergente", await postar());
    estado.precoStripe = { ...estado.precoStripe, unit_amount: PRECO.amountCents };

    for (const tipo of ["ambigua", "ja_assinado", "aguardando_pagamento", "tentar_de_novo"]) {
      estado.criarSessao.mockResolvedValueOnce({ tipo });
      await conferir(`sessão: ${tipo}`, await postar());
    }

    // os códigos que a montagem consegue provocar foram de fato vistos
    for (const c of [
      "UNAUTHORIZED",
      "FORBIDDEN",
      "PURCHASE_UNAVAILABLE_IN_APP",
      "INVALID_REQUEST",
      "NOT_CONFIGURED",
      "CONFIG_INVALID",
      "RETRY",
      "CONFLICT",
    ]) {
      expect(vistos.has(c), `cenário de ${c} não foi exercitado`).toBe(true);
    }
    // só a falta de chave é NOT_CONFIGURED; configuração errada é 500
    expect(vistos.get("NOT_CONFIGURED")).toBe(503);
    expect(vistos.get("CONFIG_INVALID")).toBe(500);
  });

  it("todo código escrito na rota e nos ajudantes dela está no contrato", async () => {
    const { readFileSync } = await import("node:fs");
    const lista = await contrato();
    const fontes = [
      "src/routes/api/shops/$shopId/billing/stripe/checkout.ts",
      "src/lib/financeiro/compra-no-app.server.ts",
    ].map((f) => readFileSync(f, "utf8"));
    const auth = readFileSync("src/lib/conta/auth-api.server.ts", "utf8");
    const escritos = new Set<string>();
    for (const f of fontes) {
      for (const m of f.matchAll(/code: "([A-Z_]+)"/g)) escritos.add(m[1]!);
      for (const m of f.matchAll(/new ApiError\(\s*\d+,\s*"([A-Z_]+)"/g)) escritos.add(m[1]!);
    }
    // ajudantes de auth-api usados pela rota (sessão, dono, corpo, idempotência)
    for (const m of auth.matchAll(
      /(?:unauthorized|forbidden|badRequest|notConfigured) = \(detail\?: string\) => new ApiError\(\d+, "([A-Z_]+)"/g,
    )) {
      escritos.add(m[1]!);
    }
    for (const m of auth.matchAll(/new ApiError\(503, "([A-Z_]+)"/g)) escritos.add(m[1]!);
    for (const m of auth.matchAll(/code: "(IDEMPOTENCY_[A-Z_]+)"/g)) escritos.add(m[1]!);
    escritos.add("ERROR"); // withApiError: erro inesperado
    for (const c of escritos) expect(lista.has(c), `código ${c} fora do contrato`).toBe(true);
    expect(escritos.size).toBeGreaterThanOrEqual(10);
  });
});
