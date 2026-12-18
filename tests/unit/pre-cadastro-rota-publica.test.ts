import { beforeEach, describe, expect, it, vi } from "vitest";

// GET /api/public/pre-registration/$token: o corpo SEMPRE leva o código (a página
// /ativar traduz) e o status separa convite inexistente (404), falha passageira
// (503: consulta ou abertura, vale tentar de novo) e convite que não serve (410).
// Auditoria do lote de tela da 002050 (Codex): invite_lookup_failed chegava como
// exceção e a página mostrava só "confira sua conexão".

const estado = vi.hoisted(() => ({
  resultado: { ok: false, error: "invite_not_found" } as Record<string, unknown>,
  permitido: true,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@/lib/plataforma/pre-registration.server", () => ({
  inspectPreRegistrationToken: async () => estado.resultado,
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  getClientIp: () => "203.0.113.9",
  checkRateLimit: async () => ({ allowed: estado.permitido, retryAfter: 60 }),
  tooManyRequests: (s: number) =>
    new Response(JSON.stringify({ error: "rate_limit_exceeded", retry_after: s }), {
      status: 429,
    }),
}));

type Handler = (a: { request: Request; params: { token: string } }) => Promise<Response>;

async function consultar() {
  const { Route } = await import("@/routes/api/public/pre-registration/$token");
  const GET = (Route as unknown as { options: { server: { handlers: Record<string, Handler> } } })
    .options.server.handlers.GET!;
  const r = await GET({
    request: new Request("https://brizu.test/api/public/pre-registration/t"),
    params: { token: "t" },
  });
  return { status: r.status, corpo: (await r.json()) as Record<string, unknown> };
}

beforeEach(() => {
  estado.permitido = true;
});

describe("rota pública do convite do pré-cadastro", () => {
  it.each([
    ["invite_not_found", 404],
    ["invite_lookup_failed", 503],
    ["pre_registration_lookup_failed", 503],
    ["pre_registration_not_found", 410],
    ["invite_open_failed", 503],
    ["invite_inactive", 410],
    ["invite_expired", 410],
    ["pre_registration_ineligible", 410],
  ])("%s -> %i, com o código no corpo", async (error, status) => {
    estado.resultado = { ok: false, error };
    const r = await consultar();
    expect(r.status).toBe(status);
    expect(r.corpo).toEqual({ ok: false, error });
  });

  it("convite válido -> 200", async () => {
    estado.resultado = { ok: true, business: { id: "b" }, expires_at: "2027-01-01" };
    expect((await consultar()).status).toBe(200);
  });

  it("limite de tentativas -> 429 com rate_limit_exceeded", async () => {
    estado.permitido = false;
    const r = await consultar();
    expect(r.status).toBe(429);
    expect(r.corpo.error).toBe("rate_limit_exceeded");
  });
});
