import { afterEach, describe, expect, it, vi } from "vitest";

import { getProviderChain } from "@/lib/sofia/ai/ai-router.server";
import { isTurnCacheEnabled } from "@/lib/sofia/sofia-turn-cache.server";

/**
 * A7 (M10-A): o roteador de IA lê pelo esquema. A única mudança de comportamento é
 * a correção da classe de defeito da fatia 8: linha `NOME=` vazia passa a valer o
 * padrão, em vez de zerar o valor (antes um modelo vazio tirava o provedor da
 * cadeia e AI_ENABLE_FALLBACKS vazio desligava os reservas).
 */

const LIMPAR = [
  "OPENAI_API_KEY",
  "OPENAI_MODEL_PRIMARY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GROQ_API_KEY",
  "DEEPSEEK_API_KEY",
  "LOVABLE_API_KEY",
  "OLLAMA_OPENAI_BASE_URL",
  "OLLAMA_API_KEY",
  "AI_ENABLE_FALLBACKS",
  "AI_FALLBACK_PROVIDERS",
  "AI_PRIMARY_PROVIDER",
  "AI_ALLOW_LOVABLE_FALLBACK",
];

function limpo() {
  for (const n of LIMPAR) vi.stubEnv(n, undefined);
}

afterEach(() => vi.unstubAllEnvs());

describe("roteador de IA: linha vazia vale o padrão", () => {
  it("modelo vazio usa o modelo padrão (antes o provedor saía da cadeia)", () => {
    limpo();
    vi.stubEnv("OPENAI_API_KEY", "sk-teste");
    vi.stubEnv("OPENAI_MODEL_PRIMARY", "");
    const cadeia = getProviderChain("primary");
    expect(cadeia.map((p) => p.id)).toContain("openai");
    expect(cadeia.find((p) => p.id === "openai")?.models.primary).toBe("gpt-4.1-mini");
  });

  it("modelo só com espaços também usa o padrão", () => {
    limpo();
    vi.stubEnv("OPENAI_API_KEY", "sk-teste");
    vi.stubEnv("OPENAI_MODEL_PRIMARY", "   ");
    expect(getProviderChain("primary").find((p) => p.id === "openai")?.models.primary).toBe(
      "gpt-4.1-mini",
    );
  });

  it("modelo configurado continua valendo", () => {
    limpo();
    vi.stubEnv("OPENAI_API_KEY", "sk-teste");
    vi.stubEnv("OPENAI_MODEL_PRIMARY", "gpt-meu");
    expect(getProviderChain("primary").find((p) => p.id === "openai")?.models.primary).toBe(
      "gpt-meu",
    );
  });

  it("AI_ENABLE_FALLBACKS vazio vale o padrão (ligado); 'false' desliga", () => {
    limpo();
    vi.stubEnv("OPENAI_API_KEY", "sk-teste");
    vi.stubEnv("GEMINI_API_KEY", "gem-teste");
    vi.stubEnv("AI_ENABLE_FALLBACKS", "");
    expect(getProviderChain("primary").map((p) => p.id)).toEqual(["openai", "gemini"]);
    vi.stubEnv("AI_ENABLE_FALLBACKS", "false");
    expect(getProviderChain("primary").map((p) => p.id)).toEqual(["openai"]);
  });

  it("chave vazia continua sem provedor (vazio = ausente, como antes)", () => {
    limpo();
    vi.stubEnv("OPENAI_API_KEY", "");
    expect(getProviderChain("primary").map((p) => p.id)).not.toContain("openai");
  });

  it("reserva da Lovable continua desligada sem AI_ALLOW_LOVABLE_FALLBACK=true", () => {
    limpo();
    vi.stubEnv("OPENAI_API_KEY", "sk-teste");
    vi.stubEnv("LOVABLE_API_KEY", "lov-teste");
    vi.stubEnv("AI_ALLOW_LOVABLE_FALLBACK", "");
    expect(getProviderChain("primary").map((p) => p.id)).not.toContain("lovable");
  });
});

describe("flags da Sofia: só 'true' liga (valor antigo do modelo continua desligado)", () => {
  it.each([["off"], ["1"], ["ON"], ["TRUE"], [""], ["   "]])(
    "SOFIA_TURN_CACHE=%j: desligado",
    (v) => {
      vi.stubEnv("SOFIA_TURN_CACHE", v);
      expect(isTurnCacheEnabled()).toBe(false);
    },
  );

  it("SOFIA_TURN_CACHE=true: ligado", () => {
    vi.stubEnv("SOFIA_TURN_CACHE", "true");
    expect(isTurnCacheEnabled()).toBe(true);
  });
});
