import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";

/**
 * Fase 3 — Server Integration
 * Valida a cadeia de fallback do AI router central.
 *
 * Estratégia: mockar `globalThis.fetch` e `@/integrations/supabase/client.server`
 * (para que `logUsage` vire no-op) e variar as respostas conforme o baseURL chamado.
 */

const SAVED_ENV: Record<string, string | undefined> = {};
const ENV_KEYS = [
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GROQ_API_KEY",
  "DEEPSEEK_API_KEY",
  "LOVABLE_API_KEY",
  "OLLAMA_OPENAI_BASE_URL",
  "OLLAMA_API_KEY",
  "AI_ALLOW_LOVABLE_FALLBACK",
  "AI_ENABLE_FALLBACKS",
  "AI_PRIMARY_PROVIDER",
  "AI_TIMEOUT_MS",
];

function snapshotEnv() {
  for (const k of ENV_KEYS) SAVED_ENV[k] = process.env[k];
}
function restoreEnv() {
  for (const k of ENV_KEYS) {
    if (SAVED_ENV[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED_ENV[k];
  }
}

function fetchResponder(handler: (url: string, init: RequestInit) => Promise<Response> | Response) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    return handler(url, init ?? {});
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function textResponse(body: string, status = 500): Response {
  return new Response(body, { status });
}

function okCompletion(text: string) {
  return jsonResponse({
    choices: [{ message: { content: text } }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
}

// Mock único do Supabase em modo estrito (correção 11): o registro de uso
// (best-effort) vai para `ai_usage_logs` no mock, conferido nos casos de fallback.
const banco = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));
const usos = () => banco.sb!.tabelas.ai_usage_logs!;

async function loadRouter() {
  const { makeSupabaseMock } = await import("../setup/supabase-mock");
  banco.sb = makeSupabaseMock({ ai_usage_logs: [] }, { gravar: true });
  vi.doMock("@/integrations/supabase/client.server", () => ({
    get supabaseAdmin() {
      return banco.sb;
    },
  }));
  vi.resetModules();
  return await import("@/lib/sofia/ai/ai-router.server");
}

describe("ai-router fallback chain", () => {
  const originalFetch = globalThis.fetch;

  // Carga a frio do roteador (com o esquema do ambiente e o zod) UMA vez, com
  // prazo próprio: sem isto o primeiro teste pagava a transformação dentro do
  // cronômetro dele e passava de 5 s com a suíte cheia. Cada teste segue com
  // vi.resetModules() e estado próprio; o que fica em cache é só a transformação.
  beforeAll(async () => {
    await loadRouter();
    vi.doUnmock("@/integrations/supabase/client.server");
  }, 30_000);

  beforeEach(() => {
    snapshotEnv();
    process.env.AI_ENABLE_FALLBACKS = "true";
    process.env.AI_ALLOW_LOVABLE_FALLBACK = "false";
    process.env.AI_PRIMARY_PROVIDER = "openai";
    process.env.OPENAI_API_KEY = "test-openai";
    process.env.GEMINI_API_KEY = "test-gemini";
    delete process.env.GROQ_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.LOVABLE_API_KEY;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    restoreEnv();
    vi.restoreAllMocks();
    vi.doUnmock("@/integrations/supabase/client.server");
  });

  it("usa OpenAI quando ele responde 200", async () => {
    globalThis.fetch = fetchResponder(async (url) => {
      if (url.includes("api.openai.com")) return okCompletion("hello from openai");
      return textResponse("not expected", 500);
    });

    const { aiChat } = await loadRouter();
    const res = await aiChat({
      feature: "test:happy",
      messages: [{ role: "user", content: "oi" }],
    });

    expect(res.ok).toBe(true);
    expect(res.provider).toBe("openai");
    expect(res.text).toBe("hello from openai");
    expect(res.fallbackFrom).toBeFalsy();
  });

  it("faz fallback para Gemini quando OpenAI retorna 500 (recuperável)", async () => {
    globalThis.fetch = fetchResponder(async (url) => {
      if (url.includes("api.openai.com")) return textResponse("internal", 500);
      if (url.includes("generativelanguage.googleapis.com"))
        return okCompletion("recovered via gemini");
      return textResponse("nope", 404);
    });

    const { aiChat } = await loadRouter();
    const res = await aiChat({
      feature: "test:fallback-500",
      messages: [{ role: "user", content: "oi" }],
    });

    expect(res.ok).toBe(true);
    expect(res.provider).toBe("gemini");
    expect(res.fallbackFrom).toBe("openai");
    expect(res.fallbackReason).toMatch(/openai/);
    expect(res.text).toBe("recovered via gemini");
    // a tentativa que falhou e a recuperação ficam registradas, nessa ordem
    expect(usos().map((u) => [u.provider, u.status, u.fallback_from ?? null])).toEqual([
      ["openai", "error", null],
      ["gemini", "ok", "openai"],
    ]);
  });

  it("não faz fallback em erro não recuperável (401) — retorna erro do provedor primário", async () => {
    const fetchMock = fetchResponder(async (url) => {
      if (url.includes("api.openai.com")) return textResponse("invalid key", 401);
      return okCompletion("should not be called");
    });
    globalThis.fetch = fetchMock;

    const { aiChat } = await loadRouter();
    const res = await aiChat({
      feature: "test:non-recoverable",
      messages: [{ role: "user", content: "oi" }],
    });

    expect(res.ok).toBe(false);
    expect(res.provider).toBe("openai");
    expect(res.error).toMatch(/401/);
    // não tentou Gemini
    const calledUrls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(calledUrls.some((u) => u.includes("googleapis.com"))).toBe(false);
  });

  it("retorna no_provider_available quando todas as chaves estão ausentes", async () => {
    for (const k of [
      "OPENAI_API_KEY",
      "GEMINI_API_KEY",
      "GOOGLE_API_KEY",
      "GROQ_API_KEY",
      "DEEPSEEK_API_KEY",
      "LOVABLE_API_KEY",
    ]) {
      delete process.env[k];
    }
    globalThis.fetch = fetchResponder(async () => {
      throw new Error("fetch should not be called when no providers are configured");
    });

    const { aiChat } = await loadRouter();
    const res = await aiChat({
      feature: "test:no-keys",
      messages: [{ role: "user", content: "oi" }],
    });

    expect(res.ok).toBe(false);
    expect(res.error).toBe("no_provider_available");
    expect(res.provider).toBeNull();
    expect(usos()).toEqual([]);
  });

  it("falha em cascata gera all_providers_failed quando todos retornam 5xx", async () => {
    globalThis.fetch = fetchResponder(async () => textResponse("boom", 503));

    const { aiChat } = await loadRouter();
    const res = await aiChat({
      feature: "test:all-fail",
      messages: [{ role: "user", content: "oi" }],
    });

    expect(res.ok).toBe(false);
    expect(res.provider).toBeNull();
    expect(res.error).toMatch(/gemini|openai/);
    expect(res.fallbackFrom).toBe("openai");
  });
});
