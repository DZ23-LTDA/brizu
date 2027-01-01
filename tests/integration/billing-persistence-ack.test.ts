/**
 * Confirmação de gravação do estado da assinatura (mock único do Supabase,
 * modo estrito — correção 11): sem confirmação da loja não há auditoria nem
 * sucesso; sem confirmação da auditoria o erro é próprio. Os demais contratos
 * de updateSubscriptionState estão em tests/unit/subscription-state-comportamento.test.ts.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const state = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  gravacao: null as unknown,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.sb;
  },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
import { updateSubscriptionState } from "@/lib/financeiro/billing/subscription-state.server";

const update = () =>
  updateSubscriptionState({
    shopId: "shop-a",
    status: "past_due",
    plan: "pro",
    cycle: "monthly",
    gateway: "manual",
    expiresAt: "2020-01-01T00:00:00Z",
  });
const escritas = () => [
  ...state.sb!.chamadasRpc.map(() => "shops"),
  ...state.sb!.chamadas.filter((c) => c.operacao !== "select").map((c) => c.tabela),
];

function montar(auditoria: "ok" | "error" | "empty" = "ok") {
  state.sb = makeSupabaseMock(
    { integration_logs: [] },
    {
      gravar: true,
      erros:
        auditoria === "error" ? { "integration_logs.insert": { message: "private-details" } } : {},
      vazios: auditoria === "empty" ? ["integration_logs.insert"] : [],
      rpc: { brizu_gravar_estado_assinatura: () => state.gravacao },
    },
  );
}

beforeEach(() => {
  state.gravacao = { data: [{ gravado: true, vencimento: "2020-01-01T00:00:00Z" }], error: null };
  montar();
});

it("confirma a loja pelo ID antes de gravar a auditoria", async () => {
  await expect(update()).resolves.toEqual({ success: true });
  expect(state.sb!.chamadasRpc[0]?.args).toMatchObject({ _shop_id: "shop-a" });
  expect(escritas()).toEqual(["shops", "integration_logs"]);
});

it.each(["error", "empty"])(
  "recusa ACK da loja %s sem afirmar sucesso ou inserir auditoria",
  async (failure) => {
    state.gravacao = {
      data: null,
      error: failure === "error" ? { message: "private-details" } : null,
    };
    await expect(update()).rejects.toThrow("SUBSCRIPTION_STATE_PERSIST_FAILED");
    expect(escritas()).toEqual(["shops"]);
    expect(state.sb!.tabelas.integration_logs).toEqual([]);
  },
);

it.each(["error", "empty"] as const)(
  "recusa ACK da auditoria %s preservando a falha parcial",
  async (failure) => {
    montar(failure);
    await expect(update()).rejects.toThrow("SUBSCRIPTION_AUDIT_PERSIST_FAILED");
    expect(escritas()).toEqual(["shops", "integration_logs"]);
  },
);
