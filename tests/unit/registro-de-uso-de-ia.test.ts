/**
 * Registro do consumo de IA pelo servidor (registrarUsoDeIa) e os dois pontos do chat da Sofia que o usam
 * (/api/sofia/chat). Antes: o chat gravava ai_usage_logs com o cliente da SESSÃO (sem política de INSERT: negado em
 * silêncio, o erro era ignorado), uma segunda gravação usava colunas que a tabela não tem (thread_id, tokens_estimated,
 * context, rate_limited, escondidas por "as never") e a de sucesso gravava tokens fixos em 0 e o "modelo" sofia_chat.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  insert: vi.fn(),
  from: vi.fn(),
  logErro: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: (...a: unknown[]) => estado.from(...a) },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: (...a: unknown[]) => estado.logErro(...a), info: vi.fn(), warn: vi.fn() },
}));

import { registrarUsoDeIa } from "@/lib/sofia/registro-de-uso-de-ia.server";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const PESSOA = "0b8a6f7e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";

beforeEach(() => {
  estado.insert.mockReset().mockResolvedValue({ error: null });
  estado.from.mockReset().mockImplementation(() => ({ insert: estado.insert }));
  estado.logErro.mockReset();
});

describe("registrarUsoDeIa: o servidor grava, com os tokens reais", () => {
  it("grava em ai_usage_logs com a loja e a pessoa recebidas e o consumo do SDK", async () => {
    await registrarUsoDeIa({
      shopId: LOJA,
      userId: PESSOA,
      feature: "sofia_chat",
      provider: "lovable",
      model: "google/gemini-3-flash",
      promptTokens: 1200,
      completionTokens: 340,
      totalTokens: 1540,
      latencyMs: 2345.6,
      status: "ok",
    });
    expect(estado.from).toHaveBeenCalledWith("ai_usage_logs");
    expect(estado.insert).toHaveBeenCalledWith({
      shop_id: LOJA,
      user_id: PESSOA,
      feature: "sofia_chat",
      provider: "lovable",
      model: "google/gemini-3-flash",
      prompt_tokens: 1200,
      completion_tokens: 340,
      total_tokens: 1540,
      latency_ms: 2346,
      status: "ok",
      error_message: null,
    });
  });

  it("consumo que o SDK não informou fica nulo (não vira 0 inventado)", async () => {
    await registrarUsoDeIa({ shopId: LOJA, userId: PESSOA, feature: "sofia_chat", status: "ok" });
    const linha = estado.insert.mock.calls[0]![0] as Record<string, unknown>;
    expect(linha.prompt_tokens).toBeNull();
    expect(linha.completion_tokens).toBeNull();
    expect(linha.total_tokens).toBeNull();
    expect(linha.latency_ms).toBe(0);
  });

  it("erro do banco vai ao logger e NÃO derruba quem chamou", async () => {
    estado.insert.mockResolvedValue({ error: { message: "negado" } });
    await expect(
      registrarUsoDeIa({ shopId: LOJA, userId: PESSOA, feature: "sofia_chat", status: "ok" }),
    ).resolves.toBeUndefined();
    expect(estado.logErro).toHaveBeenCalledWith(
      expect.stringContaining("ai_usage_logs"),
      expect.objectContaining({ message: "negado" }),
    );
  });

  it("exceção ao gravar também vai ao logger e não derruba", async () => {
    estado.from.mockImplementation(() => {
      throw new Error("sem conexão");
    });
    await expect(
      registrarUsoDeIa({ shopId: LOJA, userId: PESSOA, feature: "sofia_chat", status: "error" }),
    ).resolves.toBeUndefined();
    expect(estado.logErro).toHaveBeenCalledTimes(1);
  });
});

describe("/api/sofia/chat registra o uso de IA pelo servidor", () => {
  const fonte = readFileSync("src/routes/api/sofia/chat.ts", "utf8");

  it("nenhuma gravação de ai_usage_logs pelo cliente da sessão nem com colunas que a tabela não tem", () => {
    expect(fonte).not.toMatch(/supabase\s*\.from\(\s*["']ai_usage_logs["']/);
    expect(fonte).not.toMatch(/ai_usage_logs["']\s*as never/);
    // as colunas que a tabela não tem (a gravação antiga as escondia com "as never" e falhava sempre)
    expect(fonte).not.toContain("tokens_estimated");
    expect(fonte).not.toMatch(/rate_limited:\s*(true|false)/);
  });

  it("a cota estourada e a resposta concluída usam o auxiliar do servidor (duas chamadas, sem linha duplicada)", () => {
    const chamadas = fonte.match(/await registrarUsoDeIa\(/g) ?? [];
    expect(chamadas).toHaveLength(2);
  });

  it("a resposta concluída grava o consumo REAL do SDK e o modelo de verdade", () => {
    const i = fonte.lastIndexOf("await registrarUsoDeIa(");
    const bloco = fonte.slice(i, i + 700);
    expect(fonte).toContain("result.totalUsage");
    expect(bloco).toMatch(/promptTokens:\s*uso\?\.inputTokens/);
    expect(bloco).toMatch(/completionTokens:\s*uso\?\.outputTokens/);
    expect(bloco).toMatch(/totalTokens:\s*uso\?\.totalTokens/);
    expect(bloco).toMatch(/model:\s*picked\.modelId/);
    expect(bloco).not.toMatch(/model:\s*["']sofia_chat["']/);
    expect(bloco).not.toMatch(/Tokens:\s*0\b/);
  });

  it("o registro corre em paralelo com o salvamento da conversa e é aguardado no fim (também sem thread)", () => {
    expect(fonte).toContain("const registroDeUso: Promise<void>");
    expect((fonte.match(/await registroDeUso;/g) ?? []).length).toBe(2);
  });

  it("a loja e a pessoa vêm da sessão conferida, nunca do corpo do pedido", () => {
    for (const m of fonte.matchAll(/await registrarUsoDeIa\(\{([\s\S]*?)\}\);/g)) {
      expect(m[1]).toMatch(/shopId,/);
      expect(m[1]).toMatch(/userId,/);
      expect(m[1]).not.toMatch(/body\.|data\.|parsed\./);
    }
  });
});
