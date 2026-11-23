/**
 * AI router — testa cadeia de fallback e contratos básicos.
 * Mocka fetch global e variáveis de env.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { AIChatParams } from "@/lib/ai/ai-router.server";

// Mock logUsage indiretamente: o router importa supabaseAdmin dinamicamente.
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => ({ insert: async () => ({ data: null, error: null }) }),
  },
}));

const ENV_KEYS = [
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GROQ_API_KEY",
  "DEEPSEEK_API_KEY",
  "LOVABLE_API_KEY",
  "OLLAMA_OPENAI_BASE_URL",
  "OLLAMA_API_KEY",
  "AI_PRIMARY_PROVIDER",
  "AI_ALLOW_LOVABLE_FALLBACK",
  "AI_ENABLE_FALLBACKS",
];

function saveEnv() {
  return Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
}
function restoreEnv(saved: Record<string, string | undefined>) {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function okBody(text: string) {
  return { choices: [{ message: { content: text } }], usage: { total_tokens: 5 } };
}

const params: AIChatParams = {
  feature: "test",
  messages: [{ role: "user", content: "hello" }],
};

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  savedEnv = saveEnv();
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.AI_ENABLE_FALLBACKS = "true";
  process.env.AI_PRIMARY_PROVIDER = "openai";
  vi.resetModules();
});
afterEach(() => {
  restoreEnv(savedEnv);
  vi.restoreAllMocks();
});

describe("ai-router :: aiChat", () => {
  it("retorna no_provider_available quando nenhuma key está setada", async () => {
    const { aiChat } = await import("@/lib/ai/ai-router.server");
    const res = await aiChat(params);
    expect(res.ok).toBe(false);
    expect(res.error).toBe("no_provider_available");
  });

  it("sucesso no provedor primário (OpenAI) — sem fallback", async () => {
    process.env.OPENAI_API_KEY = "sk-test";
    const fetchSpy = vi.fn(async () => jsonResponse(200, okBody("oi")));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const { aiChat } = await import("@/lib/ai/ai-router.server");
    const res = await aiChat(params);
    expect(res.ok).toBe(true);
    expect(res.provider).toBe("openai");
    expect(res.text).toBe("oi");
    expect(res.fallbackFrom).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String((fetchSpy.mock.calls[0] as unknown[])[0])).toContain("api.openai.com");
  });

  it("habilita o router Ollama privado somente quando a URL foi configurada", async () => {
    process.env.OLLAMA_OPENAI_BASE_URL = "http://10.0.2.1:8080/v1";
    process.env.AI_PRIMARY_PROVIDER = "ollama";
    const { getProviderChain } = await import("@/lib/ai/ai-router.server");
    const chain = getProviderChain("fast");
    expect(chain[0]?.id).toBe("ollama");
    expect(chain[0]?.baseURL).toBe("http://10.0.2.1:8080/v1");
  });

  it("faz fallback OpenAI(429) → Gemini(200)", async () => {
    process.env.OPENAI_API_KEY = "sk-test";
    process.env.GEMINI_API_KEY = "g-test";
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(429, { error: "rate limited" }))
      .mockResolvedValueOnce(jsonResponse(200, okBody("from gemini")));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const { aiChat } = await import("@/lib/ai/ai-router.server");
    const res = await aiChat(params);
    expect(res.ok).toBe(true);
    expect(res.provider).toBe("gemini");
    expect(res.text).toBe("from gemini");
    expect(res.fallbackFrom).toBe("openai");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("NÃO faz fallback em erro não-recuperável (401)", async () => {
    process.env.OPENAI_API_KEY = "sk-test";
    process.env.GEMINI_API_KEY = "g-test";
    const fetchSpy = vi.fn().mockResolvedValue(jsonResponse(401, { error: "auth" }));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const { aiChat } = await import("@/lib/ai/ai-router.server");
    const res = await aiChat(params);
    expect(res.ok).toBe(false);
    expect(res.provider).toBe("openai");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("não inclui Lovable na cadeia quando AI_ALLOW_LOVABLE_FALLBACK=false", async () => {
    process.env.OPENAI_API_KEY = "sk";
    process.env.LOVABLE_API_KEY = "lov";
    process.env.AI_ALLOW_LOVABLE_FALLBACK = "false";
    const { getProviderChain } = await import("@/lib/ai/ai-router.server");
    const chain = getProviderChain("primary").map((p) => p.id);
    expect(chain).toContain("openai");
    expect(chain).not.toContain("lovable");
  });

  it("inclui Lovable apenas quando AI_ALLOW_LOVABLE_FALLBACK=true", async () => {
    process.env.OPENAI_API_KEY = "sk";
    process.env.LOVABLE_API_KEY = "lov";
    process.env.AI_ALLOW_LOVABLE_FALLBACK = "true";
    const { getProviderChain } = await import("@/lib/ai/ai-router.server");
    const chain = getProviderChain("primary").map((p) => p.id);
    expect(chain).toContain("lovable");
  });

  it("AI_ENABLE_FALLBACKS=false limita a cadeia ao primário", async () => {
    process.env.OPENAI_API_KEY = "sk";
    process.env.GEMINI_API_KEY = "g";
    process.env.AI_ENABLE_FALLBACKS = "false";
    const { getProviderChain } = await import("@/lib/ai/ai-router.server");
    const chain = getProviderChain("primary").map((p) => p.id);
    expect(chain).toEqual(["openai"]);
  });
});
