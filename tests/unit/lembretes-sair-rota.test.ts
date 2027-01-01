/**
 * Saída dos lembretes por e-mail (R62, F2 da 3275), por COMPORTAMENTO: a rota real com o banco simulado
 * só na fronteira. Abrir o link (GET) não grava; o POST grava uma vez; token que existe, que não existe e
 * de formato errado dão a MESMA página; o token não é refletido nem vai para o log; limite por IP.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Contexto = { request: Request; params: { token?: string } };
type Handler = (c: Contexto) => Promise<Response>;
const estado = vi.hoisted(() => ({
  rotas: {} as Record<string, { GET?: Handler; POST?: Handler }>,
  rpc: vi.fn(),
  limite: vi.fn(),
  erro: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute:
    (caminho: string) => (opcoes: { server: { handlers: { GET?: Handler; POST?: Handler } } }) => {
      estado.rotas[caminho] = opcoes.server.handlers;
      return opcoes;
    },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: {
    info: vi.fn(),
    error: (...a: unknown[]) => estado.erro(...a),
    warn: vi.fn(),
    debug: vi.fn(),
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: (...a: unknown[]) => estado.limite(...a),
  getClientIp: () => "192.0.2.10",
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: (...a: unknown[]) => estado.rpc(...a) },
}));

const TOKEN = "0123456789abcdef".repeat(4);
const CAMINHO = "/lembretes/sair/$token";

function chamar(metodo: "GET" | "POST", token: string | undefined, corpo?: string) {
  const handler = estado.rotas[CAMINHO]![metodo]!;
  return handler({
    request: new Request(`https://brizu.test/lembretes/sair/${token ?? ""}`, {
      method: metodo,
      body: corpo,
      headers: corpo ? { "content-type": "application/x-www-form-urlencoded" } : undefined,
    }),
    params: { token },
  });
}

beforeAll(async () => {
  await import("@/routes/lembretes.sair.$token");
});
beforeEach(() => {
  estado.rpc.mockReset();
  estado.rpc.mockResolvedValue({ data: true, error: null });
  estado.limite.mockReset();
  estado.limite.mockResolvedValue({ allowed: true });
  estado.erro.mockReset();
});

describe("GET: só mostra, não grava", () => {
  it("explica o que vai acontecer e oferece o botão, sem tocar no banco", async () => {
    const r = await chamar("GET", TOKEN);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain("Parar de receber lembretes por e-mail?");
    expect(html).toContain('<form method="post">');
    expect(html).toContain("Parar de receber por e-mail");
    expect(html).not.toContain(TOKEN);
    expect(html).not.toContain("Perfil");
    expect(estado.rpc).not.toHaveBeenCalled();
    expect(estado.limite).not.toHaveBeenCalled();
  });

  it("cabeçalhos de segurança: sem cache, sem referer, sem moldura, sem script", async () => {
    const r = await chamar("GET", TOKEN);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    expect(r.headers.get("x-frame-options")).toBe("DENY");
    expect(r.headers.get("x-robots-tag")).toContain("noindex");
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(r.headers.get("content-security-policy")).not.toContain("script-src");
  });
});

describe("POST: grava uma vez e responde igual", () => {
  it("token que existe: chama a função do banco com o token do caminho e mostra 'Pronto'", async () => {
    const r = await chamar("POST", TOKEN);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain(
      "Você não vai mais receber lembretes de agendamento por e-mail",
    );
    expect(estado.rpc).toHaveBeenCalledTimes(1);
    expect(estado.rpc).toHaveBeenCalledWith("brizu_sair_pelo_link", { _token: TOKEN });
  });

  it("o toque do Gmail (corpo List-Unsubscribe=One-Click) vale o mesmo", async () => {
    const r = await chamar("POST", TOKEN, "List-Unsubscribe=One-Click");
    expect(r.status).toBe(200);
    expect(estado.rpc).toHaveBeenCalledTimes(1);
  });

  it("token inexistente (banco diz false) dá a MESMA página, byte a byte", async () => {
    const existe = await (await chamar("POST", TOKEN)).text();
    estado.rpc.mockResolvedValue({ data: false, error: null });
    const naoExiste = await chamar("POST", "f".repeat(64));
    expect(naoExiste.status).toBe(200);
    expect(await naoExiste.text()).toBe(existe);
  });

  it("formato errado (link cortado): diz que está incompleto, sem banco nem limite, no GET e no POST", async () => {
    for (const token of ["curto", "G".repeat(64), "a".repeat(63), "a".repeat(65), "", undefined]) {
      for (const metodo of ["GET", "POST"] as const) {
        const r = await chamar(metodo, token);
        expect(r.status).toBe(400);
        const html = await r.text();
        expect(html).toContain("Este link está incompleto");
        expect(html).not.toContain("<form");
        expect(html).not.toContain("Pronto");
      }
    }
    expect(estado.rpc).not.toHaveBeenCalled();
    expect(estado.limite).not.toHaveBeenCalled();
  });

  it("usar de novo dá o mesmo resultado", async () => {
    const a = await (await chamar("POST", TOKEN)).text();
    const b = await (await chamar("POST", TOKEN)).text();
    expect(b).toBe(a);
  });

  it("erro do banco: pede para tentar de novo (503) e não loga o token", async () => {
    estado.rpc.mockResolvedValue({
      data: null,
      error: { code: "XX000", message: `falhou ${TOKEN}` },
    });
    const r = await chamar("POST", TOKEN);
    expect(r.status).toBe(503);
    expect(await r.text()).toContain("Tente o mesmo link");
    expect(JSON.stringify(estado.erro.mock.calls)).not.toContain(TOKEN);
    estado.rpc.mockRejectedValue(new Error(`boom ${"x".repeat(3)}`));
    expect((await chamar("POST", TOKEN)).status).toBe(503);
    expect(JSON.stringify(estado.erro.mock.calls)).not.toContain(TOKEN);
  });

  it("limite por IP: estourou, página 429 com retry-after e o banco não é tocado", async () => {
    estado.limite.mockResolvedValue({ allowed: false, retryAfter: 60 });
    const r = await chamar("POST", TOKEN);
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("60");
    expect(await r.text()).toContain("Tente o mesmo link");
    expect(estado.rpc).not.toHaveBeenCalled();
    expect(estado.limite.mock.calls[0]![0]).toMatch(/^lembretes_sair:/);
  });
});
