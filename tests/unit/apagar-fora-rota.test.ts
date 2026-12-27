/** POST /api/public/hooks/apagar-fora por comportamento: só com o segredo, e falha que não passa vira alerta (503). */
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
vi.mock("@/lib/lgpd/apagar-fora.server", () => ({ apagarForaDoBrizu: m.rodar }));

await import("@/routes/api/public/hooks/apagar-fora");
const chamar = () =>
  (m.post as Post)({
    request: new Request("https://example.invalid/api/public/hooks/apagar-fora", {
      method: "POST",
    }),
  });

beforeEach(() => {
  m.segredo = "ok";
  m.rodar.mockReset().mockResolvedValue({ apagados: 1, com_falha: 0 });
});

it.each([
  ["errado", 401],
  ["sem_segredo", 503],
])("ATAQUE: segredo %s não apaga nada", async (segredo, status) => {
  m.segredo = segredo;
  expect((await chamar()).status).toBe(status);
  expect(m.rodar).not.toHaveBeenCalled();
});

it("rodada boa responde 200; falha que não passa ou fila que não se lê, 503", async () => {
  expect((await chamar()).status).toBe(200);
  m.rodar.mockResolvedValueOnce({ apagados: 0, com_falha: 1 });
  expect((await chamar()).status).toBe(503);
  m.rodar.mockRejectedValueOnce(new Error("apagar_fora_fila_nao_lida"));
  expect((await chamar()).status).toBe(503);
});
