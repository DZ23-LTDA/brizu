// @vitest-environment node
/** A rota: sem pasta ou com falha avisa a plataforma e não finge que gravou. */
import { beforeEach, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  avisos: [] as Array<{ title: string; message: string }>,
  avisoLanca: false,
  rpc: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: estado.rpc,
    from: () => ({
      upsert: async (linha: { title: string; message: string }) => {
        if (estado.avisoLanca) throw new Error("fetch failed");
        estado.avisos.push(linha);
        return { error: null };
      },
    }),
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true }),
  getClientIp: () => "203.0.113.1",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));

const { Route } = await import("@/routes/api/public/hooks/lista-de-apagamentos");
const post = (segredo: string) =>
  (
    Route.options as unknown as {
      server: { handlers: { POST: (c: { request: Request }) => Promise<Response> } };
    }
  ).server.handlers.POST({
    request: new Request("https://example.invalid/api/public/hooks/lista-de-apagamentos", {
      method: "POST",
      headers: { "x-cron-secret": segredo },
    }),
  });

beforeEach(() => {
  estado.avisos.length = 0;
  estado.avisoLanca = false;
  estado.rpc.mockReset();
  vi.stubEnv("CRON_SECRET", "segredo-de-teste-com-32-caracteres!!");
  vi.stubEnv("BRIZU_PASTA_DOS_APAGAMENTOS", "");
});

it("segredo errado não lê nada", async () => {
  expect((await post("errado")).status).toBe(401);
  expect(estado.rpc).not.toHaveBeenCalled();
});

it("sem a pasta: 503 e aviso na plataforma", async () => {
  const r = await post("segredo-de-teste-com-32-caracteres!!");
  expect(r.status).toBe(503);
  expect(estado.avisos).toHaveLength(1);
  expect(estado.avisos[0]!.message).toContain("BRIZU_PASTA_DOS_APAGAMENTOS");
});

it("pasta que não grava: 503 e aviso", async () => {
  vi.stubEnv("BRIZU_PASTA_DOS_APAGAMENTOS", "/pasta/que/nao/existe");
  estado.rpc.mockResolvedValue({ data: { contas: [], mensagens: [], fichas: [] }, error: null });
  const r = await post("segredo-de-teste-com-32-caracteres!!");
  expect(r.status).toBe(503);
  expect(estado.avisos).toHaveLength(1);
});

it("banco que não responde (erro lançado): 503 e aviso", async () => {
  vi.stubEnv("BRIZU_PASTA_DOS_APAGAMENTOS", "/pasta/que/nao/existe");
  estado.rpc.mockRejectedValue(new Error("fetch failed"));
  const r = await post("segredo-de-teste-com-32-caracteres!!");
  expect(r.status).toBe(503);
  expect(estado.avisos).toHaveLength(1);
});

it("aviso que não sai não troca o 503 por erro solto", async () => {
  estado.avisoLanca = true;
  expect((await post("segredo-de-teste-com-32-caracteres!!")).status).toBe(503);
});
