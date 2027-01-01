/**
 * Rotina agendada dos arquivos da LGPD (POST /api/public/hooks/lgpd-arquivos),
 * por COMPORTAMENTO: o POST real, com o Supabase simulado só na fronteira.
 *
 * Só sucesso (200) quando a fila foi lida e esvaziou. Fila que não se lê
 * (erro do banco, permissão) ou que não esvaziou responde 503, o alerta do
 * monitoramento: arquivo pessoal no Storage nunca passa por "tudo certo".
 * Sem segredo configurado não roda (503); segredo errado é 401.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Context = { request: Request };

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  avisos: vi.fn(),
  segredo: "ok" as "ok" | "sem_segredo" | "errado",
  post: async (_context: Context): Promise<Response> => {
    throw new Error("rota dos arquivos da LGPD não registrada");
  },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: { server: { handlers: { POST: typeof mocks.post } } }) => {
    mocks.post = options.server.handlers.POST;
    return options;
  },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/config/ambiente.server", () => ({ lerAmbiente: () => "segredo-de-teste" }));
vi.mock("@/lib/seguranca/assinatura.server", () => ({
  conferirSegredoDoPedido: () => mocks.segredo,
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
  getClientIp: () => "192.0.2.1",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));
vi.mock("@/lib/lgpd/avisos-de-prazo.server", () => ({ enviarAvisosDePrazo: mocks.avisos }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: mocks.rpc,
    storage: {
      from: () => ({
        list: async () => ({ data: [], error: null }),
        remove: async () => ({ data: [], error: null }),
      }),
    },
  },
}));

await import("@/routes/api/public/hooks/lgpd-arquivos");

const pedido = () =>
  new Request("https://example.invalid/api/public/hooks/lgpd-arquivos", {
    method: "POST",
    headers: { Authorization: "Bearer segredo-de-teste" },
  });

describe("rotina dos arquivos da LGPD: só a fila vazia e lida é sucesso", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.segredo = "ok";
    mocks.avisos.mockResolvedValue({ entregues: 0, sem_entrega: 0, falhou: false });
  });

  it("fila vazia: 200", async () => {
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    const r = await mocks.post({ request: pedido() });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      ok: true,
      apagados: 0,
      ficaram: 0,
      falhou: false,
      avisos: { entregues: 0, sem_entrega: 0, falhou: false },
      correcoes: { enviados: 0, sem_envio: 0, falhou: false },
    });
  });

  it("fila que o banco não deixa ler: 503, nunca sucesso", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "42501" } });
    const r = await mocks.post({ request: pedido() });
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ ok: false, falhou: true });
  });

  it("resposta fora do formato ou exceção do banco: 503", async () => {
    mocks.rpc.mockResolvedValue({ data: { nao: "lista" }, error: null });
    expect((await mocks.post({ request: pedido() })).status).toBe(503);
    mocks.rpc.mockRejectedValue(new Error("rede"));
    expect((await mocks.post({ request: pedido() })).status).toBe(503);
  });

  it("item que não sai do Storage: fica e responde 503", async () => {
    mocks.rpc.mockImplementation(async (fn: string) =>
      fn === "lgpd_arquivos_a_apagar"
        ? { data: [{ id: 1, bucket: "nao-e-da-lgpd", caminho: "x", prefixo: false }], error: null }
        : { data: 0, error: null },
    );
    const r = await mocks.post({ request: pedido() });
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ ok: false, ficaram: 1, falhou: false });
  });

  it("avisos de prazo na mesma rodada: não ler a lista é 503; não chegar a ninguém não é", async () => {
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    mocks.avisos.mockResolvedValue({ entregues: 0, sem_entrega: 2, falhou: false });
    expect((await mocks.post({ request: pedido() })).status).toBe(200);
    mocks.avisos.mockResolvedValue({ entregues: 0, sem_entrega: 0, falhou: true });
    const r = await mocks.post({ request: pedido() });
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ ok: false, falhou: false, avisos: { falhou: true } });
  });

  it("sem segredo configurado não roda (503); segredo errado é 401", async () => {
    mocks.segredo = "sem_segredo";
    expect((await mocks.post({ request: pedido() })).status).toBe(503);
    mocks.segredo = "errado";
    expect((await mocks.post({ request: pedido() })).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.avisos).not.toHaveBeenCalled();
  });
});
