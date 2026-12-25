/**
 * Ataque da R64: Ana contrata e cancela, a loja passa para Bia, e Bia contrata. O checkout reaproveitava o último
 * cliente da LOJA, e o portal abria para Bia o cartão, o e-mail e as faturas de Ana. Aqui valem o repositório, a
 * rota do portal e a conferência de dona REAIS; simulados só o banco em memória e a Stripe.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const OUTRA_LOJA = "9b1f0c2e-4d5a-4b6c-8d7e-0f1a2b3c4d5e";
const estado = vi.hoisted(() => ({
  sb: null as unknown,
  dona: {} as Record<string, string>,
  sessoes: {} as Record<string, Record<string, unknown>>,
  criar: vi.fn(),
  expirar: vi.fn(),
  portal: vi.fn(),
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
vi.mock("@supabase/supabase-js", async (original) => ({
  ...(await original<typeof import("@supabase/supabase-js")>()),
  createClient: () => ({
    // o token do teste é "h.p.<pessoa>"
    auth: {
      getClaims: async (token: string) => ({
        data: { claims: { sub: token.split(".")[2] } },
        error: null,
      }),
    },
    rpc: async (_nome: string, a: { _shop_id: string; _user_id: string }) => ({
      data: estado.dona[a._shop_id] === a._user_id,
      error: null,
    }),
  }),
}));
vi.mock("@/lib/financeiro/stripe.server", async (original) => ({
  ...(await original<typeof import("@/lib/financeiro/stripe.server")>()),
  ambienteStripe: () => "sandbox",
  origemDoCheckout: () => "https://brizu.test",
  createStripeClient: () => stripe,
}));

const stripe = {
  billingPortal: { sessions: { create: estado.portal } },
  checkout: {
    sessions: {
      create: estado.criar,
      retrieve: async (id: string) => estado.sessoes[id],
      expire: estado.expirar,
    },
  },
};
const { criarSessaoCartaoEPix } = await import("@/lib/financeiro/billing/pix-automatico.server");
const { opcoesCartaoEPix } = await import("@/lib/financeiro/billing/pix-automatico");
const { lerCobrancaDaLoja } = await import("@/lib/financeiro/billing/cartao-e-faturas.server");
const { Route } = await import("@/routes/api/shops/$shopId/billing/stripe/portal");

const contrato = (pessoa: string, cliente: string, status: string, troca = {}) => ({
  id: `linha-${pessoa}-${status}`,
  shop_id: LOJA,
  user_id: pessoa,
  stripe_customer_id: cliente,
  status,
  cancel_at_period_end: false,
  environment: "sandbox",
  updated_at: pessoa === "ana" ? "2026-01-01T00:00:00Z" : "2026-02-01T00:00:00Z",
  ...troca,
});
function banco(contratos: Record<string, unknown>[], intencoes: Record<string, unknown>[] = []) {
  estado.sb = makeSupabaseMock(
    { stripe_subscriptions: contratos, brizu_checkout_intencoes: intencoes, shops: [] },
    {
      gravar: true,
      rpc: {
        brizu_reservar_meio: () => true,
        brizu_tomar_criacao_checkout: () => true,
        is_shop_primary_owner: (a) => {
          const { _shop_id, _user_id } = a as { _shop_id: string; _user_id: string };
          return estado.dona[_shop_id] === _user_id;
        },
      },
    },
  );
}
const contratar = (usuario: string) =>
  criarSessaoCartaoEPix(
    stripe as never,
    { mode: "subscription", line_items: [], metadata: { userId: usuario } } as never,
    opcoesCartaoEPix("monthly", 10990, "Pro"),
    { caminho: "app", loja: LOJA, usuario, preco: "price_1", ambiente: "sandbox" },
  );
async function abrirPortal(pessoa: string, loja = LOJA) {
  const { POST } = (
    Route as unknown as {
      options: { server: { handlers: { POST: (a: unknown) => Promise<Response> } } };
    }
  ).options.server.handlers;
  const r = await POST({
    request: new Request(`https://brizu.test/api/shops/${loja}/billing/stripe/portal`, {
      method: "POST",
      headers: { authorization: `Bearer h.p.${pessoa}` },
    }),
    params: { shopId: loja },
  });
  const corpo = (await r.json()) as { error?: { code?: string } };
  return { status: r.status, codigo: corpo.error?.code };
}
const intencaoAberta = (sessao: string) => ({
  id: "int-1",
  shop_id: LOJA,
  user_id: "ana",
  ambiente: "sandbox",
  rodada: 1,
  session_id: sessao,
  session_url: "https://pagar/antiga",
});

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://banco.test");
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "chave-publica-de-teste");
  estado.dona = { [LOJA]: "bia", [OUTRA_LOJA]: "carla" };
  estado.sessoes = {};
  estado.criar
    .mockReset()
    .mockResolvedValue({ id: "cs_nova", status: "open", url: "https://nova" });
  estado.expirar.mockReset().mockResolvedValue({});
  estado.portal.mockReset().mockResolvedValue({ url: "https://portal" });
});

describe("contratar depois da troca de dona", () => {
  it("ataque: a sessão da nova dona não nasce no cadastro da anterior", async () => {
    banco([contrato("ana", "cus_ana", "canceled")], [{ ...intencaoAberta(""), session_id: null }]);
    await expect(contratar("bia")).resolves.toMatchObject({ tipo: "ok" });
    expect(estado.criar).toHaveBeenCalledTimes(1);
    // sem customer, a Stripe cria um cadastro novo
    expect(estado.criar.mock.calls[0][0]).not.toHaveProperty("customer");
  });

  it("ataque: linha já gravada errada (nova dona no cadastro da anterior) também não é reaproveitada", async () => {
    banco(
      [contrato("ana", "cus_ana", "canceled"), contrato("bia", "cus_ana", "canceled")],
      [{ ...intencaoAberta(""), session_id: null }],
    );
    await contratar("bia");
    expect(estado.criar.mock.calls[0][0]).not.toHaveProperty("customer");
  });

  it("quem volta a contratar segue no próprio cadastro", async () => {
    banco(
      [contrato("ana", "cus_ana", "canceled"), contrato("bia", "cus_bia", "canceled")],
      [{ ...intencaoAberta(""), session_id: null }],
    );
    await contratar("bia");
    expect(estado.criar.mock.calls[0][0].customer).toBe("cus_bia");
  });

  it.each([
    ["aberta pela anterior", "ana", null],
    ["aberta por ela no cadastro da anterior", "bia", "cus_ana"],
  ])("sessão %s: é encerrada, nunca devolvida", async (_n, userId, customer) => {
    banco([contrato("ana", "cus_ana", "canceled")], [intencaoAberta("cs_velha")]);
    estado.sessoes.cs_velha = {
      id: "cs_velha",
      status: "open",
      url: "https://pagar/antiga",
      customer,
      metadata: { price_id: "price_1", userId },
    };
    await expect(contratar("bia")).resolves.toEqual({
      tipo: "ok",
      url: "https://nova",
      id: "cs_nova",
    });
    expect(estado.expirar).toHaveBeenCalledWith("cs_velha");
  });
});

describe("portal do cartão e das faturas, pela rota", () => {
  it("ataque: linha da nova dona com o cliente da anterior não abre, e a tela diz o que fazer", async () => {
    banco([contrato("ana", "cus_ana", "canceled"), contrato("bia", "cus_ana", "active")]);
    await expect(abrirPortal("bia")).resolves.toEqual({
      status: 409,
      codigo: "SHARED_BILLING_ACCOUNT",
    });
    expect(estado.portal).not.toHaveBeenCalled();
    await expect(lerCobrancaDaLoja(LOJA, "bia", "sandbox")).resolves.toEqual({
      situacao: "cadastro_misturado",
      assinatura: "active",
      cancelaNoFim: false,
    });
  });

  it("ataque: a mistura vale mesmo quando a outra pessoa está em outra loja", async () => {
    banco([
      contrato("ana", "cus_ana", "active", { shop_id: OUTRA_LOJA }),
      contrato("bia", "cus_ana", "active"),
    ]);
    await expect(abrirPortal("bia")).resolves.toMatchObject({ status: 409 });
    expect(estado.portal).not.toHaveBeenCalled();
  });

  it("a anterior cancela depois da troca: a nova abre só o próprio cadastro", async () => {
    banco([
      contrato("ana", "cus_ana", "canceled", { updated_at: "2026-03-01T00:00:00Z" }),
      contrato("bia", "cus_bia", "active"),
    ]);
    await expect(abrirPortal("bia")).resolves.toMatchObject({ status: 200 });
    expect(estado.portal.mock.calls[0][0].customer).toBe("cus_bia");
  });

  it("sócia, anterior e dona de outra loja são recusadas antes de ler o cadastro", async () => {
    banco([contrato("bia", "cus_bia", "active"), contrato("ana", "cus_ana", "active")]);
    await expect(abrirPortal("socia")).resolves.toMatchObject({ status: 403 });
    await expect(abrirPortal("ana")).resolves.toMatchObject({ status: 403 });
    await expect(abrirPortal("bia", OUTRA_LOJA)).resolves.toMatchObject({ status: 403 });
    expect(estado.portal).not.toHaveBeenCalled();
  });
});
