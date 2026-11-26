import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  pixError: false,
  shopError: false,
  pending: [] as Record<string, unknown>[],
  shops: [] as Record<string, unknown>[],
  update: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      // nenhuma linha marcada para invalidar na Woovi neste cenário
      let marcados = false;
      const builder = {
        select: () => builder,
        eq: (coluna: string) => {
          if (coluna === "invalidar_na_woovi") marcados = true;
          return builder;
        },
        gte: () => builder,
        lt: () => builder,
        order: () => builder,
        update: () => builder,
        is: () => builder,
        limit: () => builder,
        then: (resolve: (result: unknown) => unknown) =>
          Promise.resolve({
            data: table === "pix_charges" ? (marcados ? [] : state.pending) : state.shops,
            error: (table === "pix_charges" ? state.pixError : state.shopError)
              ? { message: "private-database-details" }
              : null,
          }).then(resolve),
      };
      return builder;
    },
  },
}));
vi.mock("@/lib/billing/subscription-state.server", () => ({
  updateSubscriptionState: state.update,
  toBillingCycle: (value: string) => (value === "yearly" ? "yearly" : "monthly"),
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
// lembretes de cobrança têm teste próprio (tests/unit/carencia-lembretes.test.ts)
vi.mock("@/lib/billing/lembretes-cobranca.server", () => ({
  enviarLembretesCobranca: vi
    .fn()
    .mockResolvedValue({ verificadas: 0, enviados: 0, falhas: 0, semCanal: 0 }),
}));
import { reconcilePendingPixCharges } from "@/lib/quest/billing.server";
import { Route } from "@/routes/api/public/hooks/billing-reconcile";
const post = (
  Route.options.server as {
    handlers: { POST: (args: { request: Request }) => Promise<Response> };
  }
).handlers.POST;
const run = (secret = "synthetic-cron") =>
  post({
    request: new Request("https://qa.invalid/api/public/hooks/billing-reconcile", {
      method: "POST",
      headers: { "x-cron-secret": secret },
    }),
  });

beforeEach(() => {
  state.pixError = false;
  state.shopError = false;
  state.pending = [];
  state.shops = [];
  state.update.mockReset().mockResolvedValue({ success: true });
  state.fetch.mockReset();
  vi.stubGlobal("fetch", state.fetch);
  vi.stubEnv("CRON_SECRET", "synthetic-cron");
  vi.stubEnv("WOOVI_APP_ID", "synthetic-provider");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("reconciliação autenticada sem falso sucesso", () => {
  it("recusa segredo inválido antes do provedor e do dunning", async () => {
    expect((await run("wrong")).status).toBe(401);
    expect(state.fetch).not.toHaveBeenCalled();
    expect(state.update).not.toHaveBeenCalled();
  });
  it("retorna 503 e não altera planos se a leitura de lojas falha", async () => {
    state.shopError = true;
    const response = await run();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ success: false });
    expect(state.update).not.toHaveBeenCalled();
  });
  it("recusa leitura Pix falha sem chamar provedor", async () => {
    state.pixError = true;
    await expect(reconcilePendingPixCharges()).rejects.toThrow("PIX_RECONCILE_QUERY_FAILED");
    expect(state.fetch).not.toHaveBeenCalled();
    expect((await run()).status).toBe(503);
  });
  it("configuração de provedor ausente não vira reconciliação concluída", async () => {
    vi.stubEnv("WOOVI_APP_ID", "");
    const response = await run();
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("WOOVI_NOT_CONFIGURED");
  });
  it.each(["http", "invalid", "network"])(
    "contabiliza falha %s sem retry nem dado privado na resposta",
    async (failure) => {
      state.pending = [{ id: "charge-a", gateway_charge_id: "provider-a" }];
      if (failure === "network")
        state.fetch.mockRejectedValue(new Error("private-provider-details"));
      else
        state.fetch.mockResolvedValue(
          new Response(
            JSON.stringify(failure === "invalid" ? {} : { error: "private-provider-details" }),
            { status: failure === "http" ? 500 : 200 },
          ),
        );
      const response = await run();
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        success: false,
        pix: { checked: 1, updated: 0, failed: 1 },
      });
      expect(state.fetch).toHaveBeenCalledTimes(1);
    },
  );
  it("falha de uma loja não oculta o resultado parcial nem interrompe as demais", async () => {
    state.shops = ["shop-a", "shop-b"].map((id) => ({
      id,
      plan: "starter",
      plan_cycle: "yearly",
      plan_expires_at: "2020-01-01T00:00:00Z",
    }));
    state.update.mockRejectedValueOnce(new Error("private-write-details"));
    const response = await run();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      success: false,
      dunning: { updated: 1, failed: 1 },
    });
    expect(state.update).toHaveBeenCalledTimes(2);
  });
  it("registra o atraso depois dos 3 dias de carência (a carência é do banco) e responde 200", async () => {
    state.shops = [
      { id: "expired", plan: "pro", plan_cycle: "yearly", plan_expires_at: "2020-01-01T00:00:00Z" },
      {
        id: "grace",
        plan: "starter",
        plan_cycle: "monthly",
        plan_expires_at: new Date(Date.now() - 86400000).toISOString(),
      },
    ];
    const response = await run();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true });
    expect(state.update).toHaveBeenCalledTimes(1);
    expect(state.update).toHaveBeenCalledWith(
      expect.objectContaining({ shopId: "expired", status: "past_due", cycle: "yearly" }),
    );
  });
  it("aceita status ACTIVE confirmado sem criar cobrança nem mudar o plano", async () => {
    state.pending = [{ id: "charge-a", gateway_charge_id: "provider-a", status: "pending" }];
    state.fetch.mockResolvedValue(new Response(JSON.stringify({ charge: { status: "ACTIVE" } })));
    const response = await run();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      pix: { checked: 1, updated: 0, failed: 0 },
    });
    expect(state.fetch).toHaveBeenCalledWith(
      "https://api.woovi.com/api/v1/charge/provider-a",
      expect.objectContaining({ headers: { Authorization: "synthetic-provider" } }),
    );
    expect(state.fetch.mock.calls[0][1]).not.toHaveProperty("method", "POST");
    expect(state.update).not.toHaveBeenCalled();
  });
  it("não trata status desconhecido do provedor como pendente confirmado", async () => {
    state.pending = [{ id: "charge-a", gateway_charge_id: "provider-a" }];
    state.fetch.mockResolvedValue(new Response(JSON.stringify({ charge: { status: "UNKNOWN" } })));
    expect((await run()).status).toBe(503);
  });
});
