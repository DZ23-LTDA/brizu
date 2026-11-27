/**
 * Rota REST POST /api/shops/:shopId/billing/stripe/checkout por COMPORTAMENTO
 * (correção 11): auth-api.server.ts REAL inteiro (sessão, dono, withApiError,
 * withIdempotency) e o serviço REAL createStripeCheckout com as barreiras reais
 * de Pix em dia e assinatura em vigor. Simulados só a borda: o createClient do
 * Supabase (token → usuário, posse por loja), a Stripe (prices.retrieve) e a
 * criação da sessão (criarSessaoCartaoEPix, testada à parte).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";
import { priceFor } from "@/lib/billing/catalog";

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
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/stripe.server", () => ({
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
vi.mock("@/lib/billing/pix-automatico.server", () => ({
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
      rpc: { brizu_pix_cobre_hoje: () => pixCobre },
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
    const { MARCA_APP_NATIVO } = await import("@/lib/app-nativo");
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

  // BUG ACHADO (src/, reportado ao orquestrador; não corrigido aqui): a chave de
  // idempotência só considera a loja (billing:checkout:<loja>), não o plano
  // pedido — a MESMA chave com outro plano devolve o checkout do primeiro, com
  // outro preço. O esperado é recusar (conflito) ou tratar o plano como parte
  // da chave. `it.fails` passa enquanto o bug existe; troque por `it` depois.
  it.fails("BUG: a mesma chave com OUTRO plano não devolve o checkout do primeiro", async () => {
    expect(
      (await postar({ chave: "troca-plano", corpo: { planCode: "pro_monthly" } })).status,
    ).toBe(200);
    estado.criarSessao.mockResolvedValue({
      tipo: "ok",
      url: "https://checkout.stripe.test/outro",
      id: "cs_2",
    });
    const outro = await postar({ chave: "troca-plano", corpo: { planCode: "pro_yearly" } });
    const corpo = await outro.json();
    // ou recusa a divergência, ou abre o checkout do plano pedido — nunca o antigo
    expect(corpo?.data?.checkoutUrl).not.toBe("https://checkout.stripe.test/s");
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

  it("checkout na Woovi: 409 transitório (religar a Stripe e repetir a chave funciona)", async () => {
    vi.stubEnv("CHECKOUT_GATEWAY", "woovi");
    expect((await postar({ chave: "religa" })).status).toBe(409);
    vi.stubEnv("CHECKOUT_GATEWAY", "stripe");
    expect((await postar({ chave: "religa" })).status).toBe(200);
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
    estado.erroStripe = { code: "resource_missing" };
    expect((await postar({ chave: "preco-depois" })).status).toBe(503);
    estado.erroStripe = null;
    expect((await postar({ chave: "preco-depois" })).status).toBe(200);
  });
});
