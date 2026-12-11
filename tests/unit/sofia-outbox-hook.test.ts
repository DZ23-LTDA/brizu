import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Mock único do Supabase em modo estrito (correção 11), sem tabelas nem RPCs:
 * a rota só entrega o cliente ao store do outbox (simulado aqui; o store real
 * tem teste próprio). Qualquer acesso direto ao banco pela rota falharia.
 */
const { processMock, createStoreMock, estado } = vi.hoisted(() => ({
  processMock: vi.fn(),
  createStoreMock: vi.fn((_admin: unknown) => ({ store: true })),
  estado: {
    sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  },
}));

vi.mock("@/integrations/supabase/client.server", async () => {
  const { makeSupabaseMock } = await import("../setup/supabase-mock");
  estado.sb = makeSupabaseMock({}, { gravar: true });
  return { supabaseAdmin: estado.sb };
});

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
    // o mock nasce uma vez (na 1ª importação da rota): zera os registros a cada teste
    estado.sb?.chamadas.splice(0);
    estado.sb?.chamadasRpc.splice(0);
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
    expect(estado.sb!.chamadas).toEqual([]);
    expect(estado.sb!.chamadasRpc).toEqual([]);
  });

  it("sem CRON_SECRET configurado, recusa até o cabeçalho vazio", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const post = await handler();
    const response = await post({
      request: new Request("http://localhost/api/public/hooks/sofia-outbox", {
        method: "POST",
        headers: { "x-cron-secret": "" },
      }),
    });
    expect(response.status).toBe(401);
    expect(processMock).not.toHaveBeenCalled();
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
    // o store recebe o cliente de servidor (o mock estrito) e é o que o worker processa
    expect(estado.sb).not.toBeNull();
    expect(createStoreMock).toHaveBeenCalledExactlyOnceWith(estado.sb);
    expect(processMock).toHaveBeenCalledWith(createStoreMock.mock.results[0]?.value);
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
