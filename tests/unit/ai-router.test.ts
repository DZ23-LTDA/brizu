/**
 * AI router — testa cadeia de fallback e contratos básicos.
 * Mocka fetch global e variáveis de env.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { AIChatParams } from "@/lib/sofia/ai/ai-router.server";

import { makeSupabaseMock } from "../setup/supabase-mock";

// Mock único do Supabase em modo estrito (correção 11): o router grava o uso em
// `ai_usage_logs` (best-effort); o mock guarda as linhas para o teste conferir
// O QUE ficou registrado. Getter: o router importa o cliente dinamicamente e o
// resetModules de cada teste recria o módulo.
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
const usos = () => estado.sb!.tabelas.ai_usage_logs!;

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
  "AI_FALLBACK_PROVIDERS",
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
  estado.sb = makeSupabaseMock({ ai_usage_logs: [] }, { gravar: true });
  vi.resetModules();
});
afterEach(() => {
  restoreEnv(savedEnv);
  vi.restoreAllMocks();
});

describe("ai-router :: aiChat", () => {
  it("retorna no_provider_available quando nenhuma key está setada", async () => {
    const { aiChat } = await import("@/lib/sofia/ai/ai-router.server");
    const res = await aiChat(params);
    expect(res.ok).toBe(false);
    expect(res.error).toBe("no_provider_available");
    // nenhum provedor tentado: nada a registrar
    expect(estado.sb!.chamadas).toEqual([]);
  });

  it("sucesso no provedor primário (OpenAI) — sem fallback", async () => {
    process.env.OPENAI_API_KEY = "sk-test";
    const fetchSpy = vi.fn(async () => jsonResponse(200, okBody("oi")));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const { aiChat } = await import("@/lib/sofia/ai/ai-router.server");
    const res = await aiChat(params);
    expect(res.ok).toBe(true);
    expect(res.provider).toBe("openai");
    expect(res.text).toBe("oi");
    expect(res.fallbackFrom).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String((fetchSpy.mock.calls[0] as unknown[])[0])).toContain("api.openai.com");
    // uso registrado: uma linha, do provedor que respondeu, com os tokens
    expect(usos()).toEqual([
      expect.objectContaining({
        feature: "test",
        provider: "openai",
        status: "ok",
        total_tokens: 5,
        fallback_from: null,
      }),
    ]);
  });

  it("falha ao gravar o uso não derruba a resposta (registro best-effort)", async () => {
    process.env.OPENAI_API_KEY = "sk-test";
    estado.sb = makeSupabaseMock(
      { ai_usage_logs: [] },
      { gravar: true, erros: { "ai_usage_logs.insert": { message: "db down" } } },
    );
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(200, okBody("oi")),
    ) as unknown as typeof fetch;
    const { aiChat } = await import("@/lib/sofia/ai/ai-router.server");
    const res = await aiChat(params);
    expect(res).toMatchObject({ ok: true, provider: "openai", text: "oi" });
    // tentou gravar (e engoliu o erro): a falha não some em silêncio por desvio
    expect(estado.sb!.chamadas).toEqual([
      expect.objectContaining({
        tabela: "ai_usage_logs",
        operacao: "insert",
        dados: expect.objectContaining({ provider: "openai", status: "ok" }),
      }),
    ]);
    expect(usos()).toEqual([]);
  });

  it("habilita o router Ollama privado somente quando a URL foi configurada", async () => {
    process.env.OLLAMA_OPENAI_BASE_URL = "http://10.0.2.1:8080/v1";
    process.env.AI_PRIMARY_PROVIDER = "ollama";
    const { getProviderChain } = await import("@/lib/sofia/ai/ai-router.server");
    const chain = getProviderChain("fast");
    expect(chain[0]?.id).toBe("ollama");
    expect(chain[0]?.baseURL).toBe("http://10.0.2.1:8080/v1");
  });

  it.each([
    [undefined, ["openai", "gemini"]],
    ["gemini,groq", ["openai", "gemini", "groq"]],
  ])("reserva %s: dado pessoal só vai a quem foi aprovado", async (pedida, esperada) => {
    for (const k of ["OPENAI_API_KEY", "GEMINI_API_KEY", "GROQ_API_KEY", "DEEPSEEK_API_KEY"]) {
      process.env[k] = "chave-de-teste";
    }
    process.env.OLLAMA_OPENAI_BASE_URL = "http://10.0.2.1:8080/v1";
    if (pedida) process.env.AI_FALLBACK_PROVIDERS = pedida;
    const { getProviderChain } = await import("@/lib/sofia/ai/ai-router.server");
    expect(getProviderChain("fast").map((p) => p.id)).toEqual(esperada);
  });

  it("faz fallback OpenAI(429) → Gemini(200)", async () => {
    process.env.OPENAI_API_KEY = "sk-test";
    process.env.GEMINI_API_KEY = "g-test";
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(429, { error: "rate limited" }))
      .mockResolvedValueOnce(jsonResponse(200, okBody("from gemini")));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const { aiChat } = await import("@/lib/sofia/ai/ai-router.server");
    const res = await aiChat(params);
    expect(res.ok).toBe(true);
    expect(res.provider).toBe("gemini");
    expect(res.text).toBe("from gemini");
    expect(res.fallbackFrom).toBe("openai");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    // a tentativa que falhou e a que deu certo ficam registradas, nessa ordem
    expect(usos()).toEqual([
      expect.objectContaining({ provider: "openai", status: "error" }),
      expect.objectContaining({ provider: "gemini", status: "ok", fallback_from: "openai" }),
    ]);
    expect(String(usos()[1]?.fallback_reason)).toContain("429");
  });

  it("NÃO faz fallback em erro não-recuperável (401)", async () => {
    process.env.OPENAI_API_KEY = "sk-test";
    process.env.GEMINI_API_KEY = "g-test";
    const fetchSpy = vi.fn().mockResolvedValue(jsonResponse(401, { error: "auth" }));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const { aiChat } = await import("@/lib/sofia/ai/ai-router.server");
    const res = await aiChat(params);
    expect(res.ok).toBe(false);
    expect(res.provider).toBe("openai");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(usos()).toEqual([expect.objectContaining({ provider: "openai", status: "error" })]);
  });

  it("a conversa vai à OpenAI com store: false, e às outras sem o campo", async () => {
    process.env.OPENAI_API_KEY = "sk";
    process.env.GEMINI_API_KEY = "gem";
    const corpos: Array<[string, Record<string, unknown>]> = [];
    globalThis.fetch = async (url, init) => {
      corpos.push([new URL(String(url)).host, JSON.parse(String(init?.body))]);
      return jsonResponse(corpos.length === 1 ? 500 : 200, okBody("ok"));
    };
    const { aiChat, getModelForTask } = await import("@/lib/sofia/ai/ai-router.server");
    const { generateText } = await import("ai");
    await aiChat(params);
    for (const provedor of ["openai", "gemini"] as const)
      await generateText({ model: getModelForTask("fast", provedor).model, prompt: "oi" });
    expect(corpos.map(([host, c]) => [host, c.store])).toEqual([
      ["api.openai.com", false],
      ["generativelanguage.googleapis.com", undefined],
      ["api.openai.com", false],
      ["generativelanguage.googleapis.com", undefined],
    ]);
  });

  it("a recusa e a queda do provedor ficam registradas sem o texto dele", async () => {
    process.env.OPENAI_API_KEY = "sk";
    process.env.GEMINI_API_KEY = "gem";
    let n = 0;
    globalThis.fetch = async () => {
      if (n++) throw new TypeError("falhou ao mandar: moro na rua tal");
      return jsonResponse(500, { error: { message: "não entendi: moro na rua tal" } });
    };
    const { aiChat } = await import("@/lib/sofia/ai/ai-router.server");
    const res = await aiChat(params);
    expect(usos().map((u) => u.error_message)).toEqual(["[openai] http_500", "[gemini] TypeError"]);
    expect(JSON.stringify([res, usos()])).not.toContain("rua tal");
  });

  it("não inclui Lovable na cadeia quando AI_ALLOW_LOVABLE_FALLBACK=false", async () => {
    process.env.OPENAI_API_KEY = "sk";
    process.env.LOVABLE_API_KEY = "lov";
    process.env.AI_ALLOW_LOVABLE_FALLBACK = "false";
    const { getProviderChain } = await import("@/lib/sofia/ai/ai-router.server");
    const chain = getProviderChain("primary").map((p) => p.id);
    expect(chain).toContain("openai");
    expect(chain).not.toContain("lovable");
  });

  it("inclui Lovable apenas quando AI_ALLOW_LOVABLE_FALLBACK=true", async () => {
    process.env.OPENAI_API_KEY = "sk";
    process.env.LOVABLE_API_KEY = "lov";
    process.env.AI_ALLOW_LOVABLE_FALLBACK = "true";
    const { getProviderChain } = await import("@/lib/sofia/ai/ai-router.server");
    const chain = getProviderChain("primary").map((p) => p.id);
    expect(chain).toContain("lovable");
  });

  it("AI_ENABLE_FALLBACKS=false limita a cadeia ao primário", async () => {
    process.env.OPENAI_API_KEY = "sk";
    process.env.GEMINI_API_KEY = "g";
    process.env.AI_ENABLE_FALLBACKS = "false";
    const { getProviderChain } = await import("@/lib/sofia/ai/ai-router.server");
    const chain = getProviderChain("primary").map((p) => p.id);
    expect(chain).toEqual(["openai"]);
  });
});
