import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { processMock, createStoreMock } = vi.hoisted(() => ({
  processMock: vi.fn(),
  createStoreMock: vi.fn(() => ({ store: true })),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { mocked: true },
}));

vi.mock("@/lib/sofia-dispatch-outbox.server", () => ({
  createSupabaseSofiaDispatchOutboxStore: createStoreMock,
  processSofiaDispatchOutbox: processMock,
}));

type HookHandler = (ctx: { request: Request }) => Promise<Response>;

async function handler(): Promise<HookHandler> {
  const mod = await import("@/routes/api/public/hooks/sofia-outbox");
  return (
    mod.Route.options as unknown as {
      server: { handlers: { POST: HookHandler } };
    }
  ).server.handlers.POST;
}

describe("Sofia outbox hook", () => {
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", "outbox-cron-secret");
    processMock.mockResolvedValue({ claimed: 2, succeeded: 1, retry: 1, dead: 0 });
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it("falha fechado sem segredo válido e não toca no outbox", async () => {
    const post = await handler();
    const response = await post({
      request: new Request("http://localhost/api/public/hooks/sofia-outbox", {
        method: "POST",
        headers: { "x-cron-secret": "wrong" },
      }),
    });

    expect(response.status).toBe(401);
    expect(processMock).not.toHaveBeenCalled();
    expect(createStoreMock).not.toHaveBeenCalled();
  });

  it("processa um lote autenticado e retorna somente contadores", async () => {
    const post = await handler();
    const response = await post({
      request: new Request("http://localhost/api/public/hooks/sofia-outbox", {
        method: "POST",
        headers: { "x-cron-secret": "outbox-cron-secret" },
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      claimed: 2,
      succeeded: 1,
      retry: 1,
      dead: 0,
    });
    expect(processMock).toHaveBeenCalledTimes(1);
  });

  it("não revela erro interno do worker", async () => {
    processMock.mockRejectedValueOnce(new Error("database credentials leaked here"));
    const post = await handler();
    const response = await post({
      request: new Request("http://localhost/api/public/hooks/sofia-outbox", {
        method: "POST",
        headers: { "x-cron-secret": "outbox-cron-secret" },
      }),
    });

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      ok: false,
      error: "outbox_processing_failed",
    });
  });
});
