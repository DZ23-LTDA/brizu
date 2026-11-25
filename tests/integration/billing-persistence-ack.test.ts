import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  results: {} as Record<string, { data: unknown; error: unknown }>,
  writes: [] as string[],
  filters: [] as unknown[][],
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    // gravação do estado: RPC atômica (brizu_gravar_estado_assinatura) em shops
    rpc: async (_nome: string, args: Record<string, unknown>) => {
      state.writes.push("shops");
      state.filters.push(["id", args._shop_id]);
      const r = state.results.shops;
      return {
        data: r.data ? [{ gravado: true, vencimento: args._fim_periodo }] : null,
        error: r.error,
      };
    },
    from: (table: string) => {
      const builder = {
        update: () => {
          state.writes.push(table);
          return builder;
        },
        insert: () => {
          state.writes.push(table);
          return builder;
        },
        select: () => builder,
        eq: (...args: unknown[]) => {
          state.filters.push(args);
          return builder;
        },
        maybeSingle: async () => state.results[table],
      };
      return builder;
    },
  },
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
import { updateSubscriptionState } from "@/lib/billing/subscription-state.server";
const update = () =>
  updateSubscriptionState({
    shopId: "shop-a",
    status: "past_due",
    plan: "pro",
    cycle: "monthly",
    gateway: "manual",
    expiresAt: "2020-01-01T00:00:00Z",
  });

beforeEach(() => {
  state.writes = [];
  state.filters = [];
  state.results = {
    shops: { data: { id: "shop-a" }, error: null },
    integration_logs: { data: { id: "audit-a" }, error: null },
  };
});
it("confirma a loja pelo ID antes de gravar a auditoria", async () => {
  await expect(update()).resolves.toEqual({ success: true });
  expect(state.filters).toContainEqual(["id", "shop-a"]);
  expect(state.writes).toEqual(["shops", "integration_logs"]);
});
it.each(["error", "empty"])(
  "recusa ACK da loja %s sem afirmar sucesso ou inserir auditoria",
  async (failure) => {
    state.results.shops = {
      data: null,
      error: failure === "error" ? { message: "private-details" } : null,
    };
    await expect(update()).rejects.toThrow("SUBSCRIPTION_STATE_PERSIST_FAILED");
    expect(state.writes).toEqual(["shops"]);
  },
);
it.each(["error", "empty"])(
  "recusa ACK da auditoria %s preservando a falha parcial",
  async (failure) => {
    state.results.integration_logs = {
      data: null,
      error: failure === "error" ? { message: "private-details" } : null,
    };
    await expect(update()).rejects.toThrow("SUBSCRIPTION_AUDIT_PERSIST_FAILED");
    expect(state.writes).toEqual(["shops", "integration_logs"]);
  },
);
