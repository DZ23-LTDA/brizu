/**
 * Rota HTTP que confere o token por conta própria (sem requireApiAuth) pergunta a sessaoDoBearer antes de agir pela pessoa:
 * a sessão do suporte vê, não age (item 1.165), e a que ainda deve o segundo fator é recusada pedindo o código.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (c: { request: Request }) => Promise<Response>;

const m = vi.hoisted(() => ({
  rotas: {} as Record<string, Record<string, Handler>>,
  estado: "suporte" as string,
  falhaDoEstado: null as { code: string; message?: string } | null,
  rpc: vi.fn(),
  desativar: vi.fn(async () => true),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: (caminho: string) => (o: { server: { handlers: Record<string, Handler> } }) => {
    m.rotas[caminho] = o.server.handlers;
    return o;
  },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true }),
  getClientIp: () => "192.0.2.1",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));
const pessoa = { data: { user: { id: "pessoa" } }, error: null };
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: m.rpc, from: vi.fn(), auth: { getUser: async () => pessoa } },
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => pessoa },
    rpc: async () => ({ data: m.falhaDoEstado ? null : m.estado, error: m.falhaDoEstado }),
  }),
}));
vi.mock("@/lib/realtime/push-orchestration.server", () => ({ unregisterDeviceToken: m.desativar }));
vi.mock("@/lib/realtime/observability.server", () => ({ logEvent: vi.fn() }));
vi.mock("@/lib/sofia/sofia-telas-internas", () => ({ TELAS_INTERNAS_DA_SOFIA_LIBERADAS: true }));

await import("@/routes/api/public/booking");
await import("@/routes/api/push/register-token");
await import("@/routes/api/sofia/chat");

const parte = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const TOKEN = `${parte({ alg: "HS256" })}.${parte({ sub: "pessoa", session_id: "s-1" })}.x`;

const CHAMADAS = [
  {
    rota: "/api/public/booking",
    metodo: "POST",
    corpo: {
      shop_id: "00000000-0000-4000-8000-000000000001",
      professional_id: "00000000-0000-4000-8000-000000000002",
      service_id: "00000000-0000-4000-8000-000000000003",
      starts_at: "2030-01-02T12:00:00Z",
      ends_at: "2030-01-02T13:00:00Z",
      guest: { name: "Cliente QA", phone: "00000000000" },
    },
  },
  {
    rota: "/api/push/register-token",
    metodo: "DELETE",
    corpo: { token: "aparelho-0123456789" },
  },
  {
    rota: "/api/sofia/chat",
    metodo: "POST",
    corpo: { messages: [{ id: "1", role: "user", parts: [{ type: "text", text: "oi" }] }] },
  },
];

const chamar = (c: (typeof CHAMADAS)[number]) =>
  m.rotas[c.rota]![c.metodo]!({
    request: new Request(`https://example.invalid${c.rota}`, {
      method: c.metodo,
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
        "idempotency-key": "qa-suporte-0001",
      },
      body: JSON.stringify(c.corpo),
    }),
  });

describe("rotas com conferência própria do token", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("SUPABASE_URL", "https://banco.invalid");
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "chave-publica");
    vi.stubEnv("TURNSTILE_DESLIGADO", "1");
    m.estado = "suporte";
    m.falhaDoEstado = null;
  });

  it.each(CHAMADAS)("$rota recusa a sessão de suporte sem gravar", async (c) => {
    const r = await chamar(c);
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ ok: false, code: "SUPORTE_NAO_PODE" });
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.desativar).not.toHaveBeenCalled();
  });

  it.each(CHAMADAS)("$rota recusa quando não dá para saber se é suporte", async (c) => {
    m.falhaDoEstado = { code: "XX000" };
    const r = await chamar(c);
    expect(r.status).toBe(503);
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.desativar).not.toHaveBeenCalled();
  });

  it.each(CHAMADAS)("$rota: quem só tem a senha é recusado e não age pela pessoa", async (c) => {
    // o banco diz o estado na resposta; com o gancho ligado, ele recusa com o motivo
    for (const gancho of [false, true]) {
      m.estado = "falta_fator";
      m.falhaDoEstado = gancho ? { code: "PT401", message: "falta_segundo_fator" } : null;
      const r = await chamar(c);
      expect(r.status).toBe(401);
      expect(await r.json()).toEqual({ ok: false, code: "SECOND_FACTOR_REQUIRED" });
    }
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.desativar).not.toHaveBeenCalled();
  });

  it("com a sessão confirmada, a pessoa segue: o aparelho dela é desativado", async () => {
    m.estado = "viva";
    const r = await chamar(CHAMADAS[1]!);
    expect(r.status).toBe(200);
    expect(m.desativar).toHaveBeenCalledWith("aparelho-0123456789", "pessoa");
  });

  it("toda rota que confere o token por conta própria pergunta pela sessão e recusa o segundo fator", () => {
    const semPergunta = readdirSync("src/routes", { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f) && f.replaceAll("\\", "/").startsWith("api/"))
      .filter((f) => {
        const texto = readFileSync(join("src/routes", f), "utf8");
        return (
          /\.auth\s*\.(getUser|getClaims)\(/.test(texto) &&
          !["sessaoDoBearer(", "recusaDoSegundoFator()"].every((t) => texto.includes(t))
        );
      });
    expect(semPergunta).toEqual([]);
  });
});
