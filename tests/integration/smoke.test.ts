import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";

/**
 * Smoke do project "integration" — valida que:
 *  1. Conseguimos mockar `fetch` global.
 *  2. O AI router central honra o contrato básico (sem provider configurado → no_provider_available).
 *  Esta é a base sobre a qual os testes de fallback chain serão construídos na Fase 2.
 */
describe("smoke:integration", () => {
  const originalFetch = globalThis.fetch;

  // Carga a frio do roteador de IA (com o esquema do ambiente e o zod) UMA vez,
  // com prazo próprio: sem isto o teste pagava a transformação dentro do
  // cronômetro dele e passava de 5 s com a suíte cheia.
  beforeAll(async () => {
    await import("@/lib/sofia/ai/ai-router.server");
  }, 30_000);
  beforeEach(() => {
    globalThis.fetch = vi.fn();
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("aiChat retorna no_provider_available quando nenhuma API key está setada", async () => {
    const saved = {
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      GOOGLE_API_KEY: process.env.GOOGLE_API_KEY,
      GROQ_API_KEY: process.env.GROQ_API_KEY,
      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
      LOVABLE_API_KEY: process.env.LOVABLE_API_KEY,
    };
    for (const k of Object.keys(saved)) delete process.env[k];
    try {
      const { aiChat } = await import("@/lib/sofia/ai/ai-router.server");
      const res = await aiChat({
        feature: "smoke",
        messages: [{ role: "user", content: "ping" }],
      });
      expect(res.ok).toBe(false);
      expect(res.error).toBe("no_provider_available");
      expect(res.provider).toBeNull();
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
    }
  });
});
