import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* A porta pública da contagem (20261124003775): a resposta é sempre a mesma; o que muda é o que chega ao banco. */
const mocks = vi.hoisted(() => ({ limite: vi.fn(), rpc: vi.fn(), aviso: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: mocks.rpc } }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: mocks.limite,
  getClientIp: () => "203.0.113.7",
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: mocks.aviso, error: vi.fn() } }));

import { Route } from "@/routes/api/public/passo-do-site";

type Porta = {
  options: { server: { handlers: { POST: (c: { request: Request }) => Promise<Response> } } };
};
async function chamar(corpo: unknown, origin = "http://localhost") {
  const resposta = await (Route as unknown as Porta).options.server.handlers.POST({
    request: new Request("http://localhost/api/public/passo-do-site", {
      method: "POST",
      headers: { origin },
      body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
    }),
  });
  // a resposta não conta a ninguém o que aconteceu
  expect([resposta.status, await resposta.text(), resposta.headers.get("cache-control")]).toEqual([
    204,
    "",
    "no-store",
  ]);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("VITE_MEDICAO_DO_SITE", "true");
  vi.stubEnv("SUPABASE_URL", "http://localhost");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-only");
  mocks.limite.mockResolvedValue({ allowed: true });
  mocks.rpc.mockResolvedValue({ error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/public/passo-do-site", () => {
  it("soma o passo com a origem da lista e mais nada do que veio", async () => {
    await chamar({ passo: "planos", origem: "google", email: "maria@exemplo.com" });
    expect(mocks.rpc.mock.calls).toEqual([
      ["brizu_contar_passo_do_site", { _passo: "planos", _origem: "google" }],
    ]);
  });

  it.each([undefined, null, "maria@exemplo.com", 7, { a: 1 }])(
    "origem %j conta o passo sem origem",
    async (origem) => {
      await chamar({ passo: "cadastro", origem });
      expect(mocks.rpc.mock.calls).toEqual([
        ["brizu_contar_passo_do_site", { _passo: "cadastro", _origem: "sem_origem" }],
      ]);
    },
  );

  it.each([
    ["passo fora da lista", { passo: "senha" }],
    ["sem passo", {}],
    ["corpo ilegível", "{"],
    ["corpo grande", { passo: "planos", lixo: "x".repeat(2000) }],
  ])("%s não chega ao banco", async (_nome, corpo) => {
    await chamar(corpo);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("outro site não conta", async () => {
    await chamar({ passo: "planos" }, "https://outro.exemplo");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("o limite é só desta contagem, e a chave não mostra o IP", async () => {
    mocks.limite.mockResolvedValue({ allowed: false });
    await chamar({ passo: "planos" });
    expect(mocks.rpc).not.toHaveBeenCalled();
    const [chave, teto, janela] = mocks.limite.mock.calls[0]!;
    expect(chave).toMatch(/^passo-do-site:/);
    expect(chave).not.toContain("203.0.113.7");
    expect([teto, janela]).toEqual([60, 3600]);
  });

  it("desligada, nem olha quem pediu", async () => {
    vi.stubEnv("VITE_MEDICAO_DO_SITE", "false");
    await chamar({ passo: "planos", origem: "google" });
    expect(mocks.limite).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("falha do banco vira aviso só com o passo e o código", async () => {
    mocks.rpc.mockResolvedValue({ error: { code: "57014", message: "detalhe interno" } });
    await chamar({ passo: "planos" });
    expect(mocks.aviso.mock.calls).toEqual([
      ["passo do site não contado", { passo: "planos", codigo: "57014" }],
    ]);
  });
});
