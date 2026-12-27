/** POST /api/public/hooks/google-encerrar por comportamento: só com o segredo, e conexão presa vira alerta (503). */
import { beforeEach, expect, it, vi } from "vitest";

type Post = (c: { request: Request }) => Promise<Response>;
const m = vi.hoisted(() => ({ post: null as unknown, segredo: "ok", rodar: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: { server: { handlers: { POST: unknown } } }) => {
    m.post = o.server.handlers.POST;
    return o;
  },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/config/ambiente.server", () => ({ lerAmbiente: () => "segredo-de-teste" }));
vi.mock("@/lib/seguranca/assinatura.server", () => ({ conferirSegredoDoPedido: () => m.segredo }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
  getClientIp: () => "192.0.2.1",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));
vi.mock("@/lib/google/google-encerrar.server", () => ({ encerrarConexoesDoGoogle: m.rodar }));

await import("@/routes/api/public/hooks/google-encerrar");
const chamar = () =>
  (m.post as Post)({
    request: new Request("https://example.invalid/api/public/hooks/google-encerrar", {
      method: "POST",
    }),
  });

beforeEach(() => {
  m.segredo = "ok";
  m.rodar.mockReset().mockResolvedValue({ ligada: true, encerradas: 1, pendentes: 0, presas: 0 });
});

it.each([
  ["errado", 401],
  ["sem_segredo", 503],
])("ATAQUE: segredo %s não roda a limpeza", async (segredo, status) => {
  m.segredo = segredo;
  expect((await chamar()).status).toBe(status);
  expect(m.rodar).not.toHaveBeenCalled();
});

it("rodada boa responde 200; conexão presa ou fila que não se lê, 503", async () => {
  expect((await chamar()).status).toBe(200);
  m.rodar.mockResolvedValueOnce({ ligada: true, encerradas: 0, pendentes: 2, presas: 1 });
  expect((await chamar()).status).toBe(503);
  m.rodar.mockRejectedValueOnce(new Error("google_encerrar_fila_nao_lida"));
  expect((await chamar()).status).toBe(503);
});
