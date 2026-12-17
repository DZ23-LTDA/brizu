import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Rota do token de push nativo: o registro está desligado no código até o envio
 * nativo e a troca atômica de dono existirem; o logout tem uma remoção
 * autenticada (posse do token + sessão válida), com teto por pessoa.
 */
const estado = vi.hoisted(() => ({
  usuario: "user-a" as string | null,
  desativou: true,
  permitido: true,
  desativar: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    auth: {
      getUser: async () =>
        estado.usuario
          ? { data: { user: { id: estado.usuario } }, error: null }
          : { data: { user: null }, error: { message: "jwt" } },
    },
  },
}));
vi.mock("@/lib/realtime/push-orchestration.server", () => ({
  unregisterDeviceToken: async (token: string, usuario: string) => {
    estado.desativar(token, usuario);
    return estado.desativou;
  },
}));

vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: estado.permitido }),
}));
vi.mock("@/lib/realtime/observability.server", () => ({ logEvent: () => undefined }));

const { Route } = await import("@/routes/api/push/register-token");
type Manipulador = (ctx: { request: Request }) => Promise<Response>;
const handlers = (Route.options.server as { handlers: Record<string, Manipulador> }).handlers;

const TOKEN = "token-do-aparelho-1234567890";
const pedido = (metodo: string, corpo: unknown, autorizacao = "Bearer sessao") =>
  new Request("http://localhost/api/push/register-token", {
    method: metodo,
    headers: { "Content-Type": "application/json", Authorization: autorizacao },
    body: JSON.stringify(corpo),
  });

describe("rota do token de push nativo", () => {
  beforeEach(() => {
    estado.usuario = "user-a";
    estado.desativou = true;
    estado.permitido = true;
    estado.desativar.mockReset();
  });

  it("registro do token nativo: desligado (503), nada é gravado nem reatribuído", async () => {
    const r = await handlers.POST({
      request: pedido("POST", {
        token: TOKEN,
        platform: "android",
        shop_id: "11111111-1111-4111-8111-111111111111",
      }),
    });
    expect(r.status).toBe(503);
    await expect(r.json()).resolves.toEqual({ ok: false, error: "push_nativo_desligado" });
  });

  it("remoção no logout: desativa o token do aparelho (posse do token + sessão válida)", async () => {
    const r = await handlers.DELETE({ request: pedido("DELETE", { token: TOKEN }) });
    expect(r.status).toBe(200);
    // só as linhas da PRÓPRIA pessoa logada: nunca as de outro usuário ou loja
    expect(estado.desativar).toHaveBeenCalledWith(TOKEN, "user-a");
  });

  it("remoção sem sessão válida: 401 e nada é desativado", async () => {
    estado.usuario = null;
    const r = await handlers.DELETE({ request: pedido("DELETE", { token: TOKEN }) });
    expect(r.status).toBe(401);
    expect(estado.desativar).not.toHaveBeenCalled();
    const semCabecalho = await handlers.DELETE({
      request: pedido("DELETE", { token: TOKEN }, ""),
    });
    expect(semCabecalho.status).toBe(401);
  });

  it("remoção que falha no banco: 500", async () => {
    estado.desativou = false;
    const r = await handlers.DELETE({ request: pedido("DELETE", { token: TOKEN }) });
    expect(r.status).toBe(500);
  });

  it("remoção acima do teto por pessoa: 429 e nada é desativado", async () => {
    estado.permitido = false;
    const r = await handlers.DELETE({ request: pedido("DELETE", { token: TOKEN }) });
    expect(r.status).toBe(429);
    expect(estado.desativar).not.toHaveBeenCalled();
  });

  it("remoção com corpo inválido: 400", async () => {
    const r = await handlers.DELETE({ request: pedido("DELETE", { token: "curto" }) });
    expect(r.status).toBe(400);
  });
});
