/**
 * Registro do consumo de IA pelo servidor (registrarUsoDeIa). Quem o chama é provado por comportamento em
 * sofia-uso-de-ia.test.ts (chat) e sofia-dados-ao-provedor.test.ts (WhatsApp).
 */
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

import { registrarUsoDeIa, tipoDoErro } from "@/lib/sofia/registro-de-uso-de-ia.server";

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

describe("tipoDoErro: diz o que houve sem levar a mensagem do provedor", () => {
  it("tipo e código HTTP, também dentro da tentativa esgotada", () => {
    const erro = Object.assign(new Error("chave sk-123 recusada: quero cortar o cabelo"), {
      name: "AI_APICallError",
      statusCode: 401,
    });
    expect(tipoDoErro(erro)).toBe("AI_APICallError 401");
    expect(tipoDoErro(Object.assign(new Error("x"), { lastError: erro }))).toBe(
      "AI_APICallError 401",
    );
    expect(tipoDoErro(undefined)).toBe("Error");
  });
});
