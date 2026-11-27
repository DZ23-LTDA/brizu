/**
 * Rota REST POST /api/shops/:shopId/billing/woovi/charge (Pix) por
 * COMPORTAMENTO (correção 11): auth-api.server.ts REAL (sessão, dono,
 * idempotência). A emissão do Pix em si (createPixCharge) tem teste próprio em
 * tests/unit/checkout-meios-barreira.test.ts; aqui ela é simulada para provar o
 * contrato da rota: o que fica gravado na chave e o que não fica.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  tokens: {} as Record<string, string>,
  posse: {} as Record<string, string[]>,
  criarPix: vi.fn(),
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
vi.mock("@/lib/quest/billing.server", () => ({
  createPixCharge: (...a: unknown[]) => estado.criarPix(...a),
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
const PIX = { chargeId: "pix-1", status: "pending", amountCents: 9900, brCode: "000201..." };

type Handler = (a: { request: Request; params: { shopId: string } }) => Promise<Response>;
let pedido = 0;
async function postar(o: { token?: string | null; chave?: string | null; corpo?: unknown } = {}) {
  const token = o.token === undefined ? "h.p.token-dono-a" : o.token;
  const chave = o.chave === undefined ? `pedido-${++pedido}` : o.chave;
  const { Route } = await import("@/routes/api/shops/$shopId/billing/woovi/charge");
  const POST = (Route as unknown as { options: { server: { handlers: Record<string, Handler> } } })
    .options.server.handlers.POST!;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (chave) headers["idempotency-key"] = chave;
  return POST({
    request: new Request(`https://brizu.test/api/shops/${LOJA}/billing/woovi/charge`, {
      method: "POST",
      headers,
      body: JSON.stringify(o.corpo ?? { planCode: "pro_monthly" }),
    }),
    params: { shopId: LOJA },
  });
}
const gravadas = () =>
  (estado.sb!.tabelas.idempotency_keys ?? []).filter((l) => l.response_status != null);

beforeAll(async () => {
  await import("@/routes/api/shops/$shopId/billing/woovi/charge");
}, 60_000);

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://supabase.test");
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "chave-publica-de-teste");
  estado.tokens = { "h.p.token-dono-a": "dono-a", "h.p.token-dono-b": "dono-b" };
  estado.posse = { "dono-a": [LOJA], "dono-b": [LOJA_B] };
  estado.criarPix.mockReset().mockResolvedValue(PIX);
  estado.sb = makeSupabaseMock(
    { idempotency_keys: [] },
    { gravar: true, unicas: { idempotency_keys: ["key"] } },
  );
});
afterEach(() => vi.unstubAllEnvs());

describe("Pix REST: sessão, dono e idempotência", () => {
  it("o dono gera o Pix com a chave escopada pela loja", async () => {
    const r = await postar({ chave: "um" });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, data: PIX });
    expect(estado.criarPix).toHaveBeenCalledWith(LOJA, "pro_monthly", `billing:woovi:${LOJA}:um`);
  });

  it("repetir a mesma chave devolve o MESMO Pix sem gerar outro (nunca cobra duas vezes)", async () => {
    const a = await (await postar({ chave: "repete" })).json();
    const b = await (await postar({ chave: "repete" })).json();
    expect(b).toEqual(a);
    expect(estado.criarPix).toHaveBeenCalledTimes(1);
  });

  // BUG ACHADO (src/, reportado ao orquestrador; não corrigido aqui): a chave só
  // considera a loja (billing:woovi:<loja>) — a MESMA chave com outro plano
  // devolve o Pix (QR e valor) do primeiro plano. `it.fails` até a correção.
  it.fails("BUG: a mesma chave com OUTRO plano não devolve o Pix do primeiro", async () => {
    await postar({ chave: "troca-plano", corpo: { planCode: "pro_monthly" } });
    estado.criarPix.mockResolvedValue({ ...PIX, chargeId: "pix-2", amountCents: 99000 });
    const outro = await (
      await postar({ chave: "troca-plano", corpo: { planCode: "pro_yearly" } })
    ).json();
    expect(outro?.data?.chargeId).not.toBe("pix-1");
  });

  it("sem sessão: 401; dono de outra loja: 403; nada gerado", async () => {
    expect((await postar({ token: null })).status).toBe(401);
    expect((await postar({ token: "h.p.token-dono-b" })).status).toBe(403);
    expect(estado.criarPix).not.toHaveBeenCalled();
  });

  it("sem chave de idempotência ou com plano inválido: 400 e nada gerado", async () => {
    expect((await postar({ chave: null })).status).toBe(400);
    expect((await postar({ corpo: {} })).status).toBe(400);
    expect(estado.criarPix).not.toHaveBeenCalled();
  });
});

describe("Pix REST: estados que mudam não ficam gravados na chave", () => {
  it("Woovi não configurada: 503 sem gravar; depois de configurar, a mesma chave gera o Pix", async () => {
    estado.criarPix.mockRejectedValueOnce(new Error("WOOVI_NOT_CONFIGURED"));
    const r = await postar({ chave: "configura-depois" });
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: { code: "NOT_CONFIGURED" } });
    expect(gravadas()).toEqual([]);
    const retry = await postar({ chave: "configura-depois" });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ data: PIX });
    expect(estado.criarPix).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["GATEWAY_INATIVO", 409, "GATEWAY_INACTIVE"],
    ["PIX_EM_DIA", 409, "ALREADY_PAID"],
    ["PIX_JA_PAGO", 409, "ALREADY_PAID"],
    ["OUTRO_MEIO_PENDENTE", 409, "PAYMENT_PENDING"],
    ["PIX_PENDENTE", 409, "PAYMENT_PENDING"],
    ["WOOVI_CHARGE_INCERTO", 503, "RETRY"],
    ["PIX_STATUS_UNAVAILABLE", 503, "RETRY"],
  ] as const)("%s: %i sem gravar a chave; a repetição reexecuta", async (erro, status, codigo) => {
    estado.criarPix.mockRejectedValueOnce(new Error(erro));
    const r = await postar({ chave: `estado-${erro}` });
    expect(r.status).toBe(status);
    expect(await r.json()).toMatchObject({ error: { code: codigo } });
    expect(gravadas()).toEqual([]);
    expect((await postar({ chave: `estado-${erro}` })).status).toBe(200);
  });

  it("plano inválido é definitivo: fica gravado e a repetição não reexecuta", async () => {
    estado.criarPix.mockRejectedValue(new Error("INVALID_PLAN_CODE"));
    expect((await postar({ chave: "plano-ruim" })).status).toBe(400);
    expect((await postar({ chave: "plano-ruim" })).status).toBe(400);
    expect(estado.criarPix).toHaveBeenCalledTimes(1);
  });

  it("erro inesperado: 500 genérico sem vazar a mensagem", async () => {
    estado.criarPix.mockRejectedValueOnce(new Error("detalhe-privado"));
    const r = await postar();
    expect(r.status).toBe(500);
    expect(await r.text()).not.toContain("detalhe-privado");
  });
});
