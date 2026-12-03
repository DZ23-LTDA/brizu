import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

/*
 * Mock único do Supabase em modo estrito (correção 11): `push_subscriptions`
 * é lida pelo filtro do usuário e a limpeza das inscrições vencidas (404/410)
 * apaga de fato da tabela — inscrições de outro usuário provam o isolamento.
 */
const state = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  send: vi.fn(),
  log: vi.fn(),
  configure: vi.fn(),
}));
vi.mock("web-push", () => ({
  default: { setVapidDetails: state.configure, sendNotification: state.send },
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: state.log } }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.sb;
  },
}));

const subscription = {
  id: "sub-a",
  user_id: "user-a",
  endpoint: "https://push.invalid/endpoint-secret",
  p256dh: "synthetic",
  auth: "synthetic",
};
const subB = { ...subscription, id: "sub-b" };
const deOutro = { ...subscription, id: "sub-outro", user_id: "user-z" };

function montar(
  subs: Array<Record<string, unknown>>,
  extra: Pick<OpcoesSupabaseMock, "erros" | "vazios"> = {},
): void {
  state.sb = makeSupabaseMock({ push_subscriptions: subs }, { gravar: true, ...extra });
}
const ids = () => (state.sb!.tabelas.push_subscriptions ?? []).map((s) => s.id);

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("VAPID_PUBLIC_KEY", "synthetic-public");
  vi.stubEnv("VAPID_PRIVATE_KEY", "synthetic-private");
  montar([subscription, deOutro]);
  state.send.mockResolvedValue({ statusCode: 201 });
});
afterEach(() => vi.unstubAllEnvs());

describe("push provider and persistence receipts", () => {
  it.each([
    ["erro na leitura", { erros: { "push_subscriptions.select": { message: "unavailable" } } }],
    ["leitura sem confirmação (data null)", { vazios: ["push_subscriptions.select"] }],
  ] as const)("propagates subscriptions query failure before dispatch: %s", async (_, extra) => {
    montar([subscription], extra);
    const { sendPushToUser } = await import("@/lib/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).rejects.toThrow(
      "push_subscriptions_read_failed",
    );
    expect(state.send).not.toHaveBeenCalled();
  });

  it("accepts a confirmed empty subscription list (só há inscrições de OUTRO usuário)", async () => {
    montar([deOutro]);
    const { sendPushToUser } = await import("@/lib/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).resolves.toMatchObject({
      subscriptions: 0,
      sent: 0,
    });
    expect(state.send).not.toHaveBeenCalled();
  });

  it("keeps partial delivery uncertain without exposing endpoint/provider error", async () => {
    montar([subscription, subB]);
    state.send.mockResolvedValueOnce({ statusCode: 201 }).mockRejectedValueOnce({
      statusCode: 503,
      body: "provider-secret",
      endpoint: subscription.endpoint,
    });
    const { sendPushToUser } = await import("@/lib/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).rejects.toThrow(
      "outbox_delivery_uncertain",
    );
    expect(state.send).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(state.log.mock.calls)).not.toMatch(/endpoint-secret|provider-secret/);
    // falha temporária não apaga inscrição nenhuma
    expect(ids()).toEqual(["sub-a", "sub-b"]);
  });

  it("inscrição vencida (410) é apagada da tabela; a válida e a de outro usuário ficam", async () => {
    montar([subscription, subB, deOutro]);
    state.send
      .mockResolvedValueOnce({ statusCode: 201 })
      .mockRejectedValueOnce({ statusCode: 410 });
    const { sendPushToUser } = await import("@/lib/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).resolves.toMatchObject({
      subscriptions: 2,
      sent: 1,
      failed: 0,
    });
    expect(ids()).toEqual(["sub-a", "sub-outro"]);
  });

  it("keeps the effect uncertain when stale-subscription cleanup fails after another delivery", async () => {
    montar([subscription, subB], {
      erros: { "push_subscriptions.delete": { message: "db unavailable" } },
    });
    state.send
      .mockResolvedValueOnce({ statusCode: 201 })
      .mockRejectedValueOnce({ statusCode: 410 });
    const { sendPushToUser } = await import("@/lib/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).rejects.toThrow(
      "outbox_delivery_uncertain",
    );
    expect(state.send).toHaveBeenCalledTimes(2);
  });

  it("confirms all deliveries (só as inscrições do próprio usuário)", async () => {
    const { sendPushToUser } = await import("@/lib/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).resolves.toMatchObject({
      configured: true,
      subscriptions: 1,
      sent: 1,
      failed: 0,
    });
    expect(state.send).toHaveBeenCalledTimes(1);
    expect(state.send.mock.calls[0]?.[0]).toEqual({
      endpoint: subscription.endpoint,
      keys: { p256dh: "synthetic", auth: "synthetic" },
    });
  });

  it("sem VAPID: nada é lido nem enviado", async () => {
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    const { sendPushToUser } = await import("@/lib/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).resolves.toEqual({
      configured: false,
      subscriptions: 0,
      sent: 0,
      failed: 0,
    });
    expect(state.sb!.chamadas).toEqual([]);
    expect(state.send).not.toHaveBeenCalled();
  });
});
