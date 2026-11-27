import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  reconcile: vi.fn(),
  watch: vi.fn(),
  update: vi.fn(),
  status: vi.fn(),
  transitorias: [] as unknown[],
  row: { professional_id: "pro-a" } as Record<string, unknown>,
  ack: {
    data: { professional_id: "pro-a" } as { professional_id: string } | null,
    error: null as object | null,
  },
}));
vi.mock("@/lib/google-calendar.server", () => ({
  reconcileCalendarEvents: mocks.reconcile,
  watchProfessionalCalendar: mocks.watch,
}));
vi.mock("@/lib/quest/google-calendar-api.server", () => ({
  getCalendarTokenRow: vi.fn(async () => mocks.row),
  getGoogleCalendarStatus: mocks.status,
}));
vi.mock("@/lib/quest/auth-api.server", () => ({
  requireApiAuth: vi.fn().mockResolvedValue({ tenantId: "shop-a" }),
  assertCanManageProfessional: vi.fn().mockResolvedValue(undefined),
  withApiError: (handler: unknown) => handler,
  withIdempotency: async (
    _ctx: unknown,
    _request: unknown,
    _scope: unknown,
    handler: () => Promise<{ status: number; body: unknown; transitoria?: true }>,
  ) => {
    const result = await handler();
    if (result.transitoria) mocks.transitorias.push(result.body);
    return Response.json(result.body, { status: result.status });
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => {
      const builder: Record<string, unknown> = {};
      builder.update = (...args: unknown[]) => {
        mocks.update(...args);
        return builder;
      };
      builder.eq = builder.neq = builder.is = builder.select = () => builder;
      builder.maybeSingle = async () => mocks.ack;
      return builder;
    },
  },
}));
import { Route } from "../../src/routes/api/professionals/$professionalId/google-calendar/sync";
const post = (
  Route.options.server as unknown as {
    handlers: {
      POST: (input: { request: Request; params: { professionalId: string } }) => Promise<Response>;
    };
  }
).handlers.POST;
const execute = () =>
  post({
    request: new Request("http://qa.invalid/api/professionals/pro-a/google-calendar/sync", {
      method: "POST",
    }),
    params: { professionalId: "pro-a" },
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.reconcile.mockResolvedValue({ ok: true, count: 1 });
  mocks.watch.mockResolvedValue({ ok: true });
  mocks.status.mockResolvedValue({ state: "CONNECTED" });
  mocks.ack = { data: { professional_id: "pro-a" }, error: null };
  mocks.transitorias = [];
  mocks.row = { professional_id: "pro-a" };
});
describe("manual Google sync acknowledges only confirmed work", () => {
  it("registers the channel first and does not mark connected after incomplete reconciliation", async () => {
    mocks.reconcile.mockResolvedValue({ ok: false, count: 0 });
    const response = await execute();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: "SYNC_INCOMPLETE" } });
    expect(mocks.watch).toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.status).not.toHaveBeenCalled();
  });
  it("does not reread or mark connected after an unconfirmed watch", async () => {
    mocks.watch.mockResolvedValue({ ok: false });
    expect((await execute()).status).toBe(503);
    expect(mocks.reconcile).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.status).not.toHaveBeenCalled();
  });
  it.each(["error", "empty", "wrong-owner"])("rejects the final state ACK %s", async (failure) => {
    mocks.ack = {
      data: failure === "wrong-owner" ? { professional_id: "pro-b" } : null,
      error: failure === "error" ? {} : null,
    };
    expect((await execute()).status).toBe(503);
    expect(mocks.status).not.toHaveBeenCalled();
  });
  it("returns success only after reconciliation, watch and persisted state", async () => {
    const response = await execute();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { state: "CONNECTED" } });
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({ state: "CONNECTED", error_message: null }),
    );
  });
  it("outra releitura em andamento: 409 transitório, sem marcar sincronizado", async () => {
    mocks.reconcile.mockResolvedValue({ ok: false, count: 0, adiada: true });
    const response = await execute();
    expect(response.status).toBe(409);
    expect(mocks.update).not.toHaveBeenCalled();
    // não fica gravado na idempotência: repetir com a mesma chave reavalia
    expect(mocks.transitorias).toHaveLength(1);
  });
  it("releitura pendente: registra o canal, mas não marca sincronizado", async () => {
    mocks.reconcile.mockResolvedValue({ ok: true, count: 1, pendente: true });
    const response = await execute();
    expect(response.status).toBe(409);
    expect(mocks.watch).toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.transitorias).toHaveLength(1);
  });
  it("canal em dia (vence em mais de 48 h): não troca o canal a cada clique", async () => {
    mocks.row = {
      professional_id: "pro-a",
      gcal_channel_id: "dz23-atual",
      gcal_expiration: new Date(Date.now() + 5 * 86400_000).toISOString(),
    };
    const response = await execute();
    expect(response.status).toBe(200);
    expect(mocks.watch).not.toHaveBeenCalled();
    expect(mocks.reconcile).toHaveBeenCalled();
  });
  it("maps transport failure to retryable sanitized response", async () => {
    mocks.watch.mockRejectedValue(new Error("synthetic-provider-sensitive-detail"));
    const response = await execute();
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("sensitive");
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
