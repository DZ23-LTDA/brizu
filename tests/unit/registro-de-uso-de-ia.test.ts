/**
 * Registro do consumo de IA pelo servidor (registrarUsoDeIa). Quem o chama é provado por comportamento em
 * sofia-uso-de-ia.test.ts (chat) e sofia-dados-ao-provedor.test.ts (WhatsApp).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  insert: vi.fn(),
  from: vi.fn(),
  logErro: vi.fn(),
  prazo: null as AbortSignal | null,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: (...a: unknown[]) => estado.from(...a) },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: (...a: unknown[]) => estado.logErro(...a), info: vi.fn(), warn: vi.fn() },
}));

let registrarUsoDeIa: typeof import("@/lib/sofia/registro-de-uso-de-ia.server").registrarUsoDeIa;
let somarConsumo: typeof import("@/lib/sofia/registro-de-uso-de-ia.server").somarConsumo;
let tipoDoErro: typeof import("@/lib/sofia/registro-de-uso-de-ia.server").tipoDoErro;

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const PESSOA = "0b8a6f7e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";

beforeEach(async () => {
  // a lista de usos perdidos vive no módulo: cada teste começa com a dele
  vi.resetModules();
  ({ registrarUsoDeIa, somarConsumo, tipoDoErro } =
    await import("@/lib/sofia/registro-de-uso-de-ia.server"));
  estado.insert.mockReset().mockResolvedValue({ error: null });
  estado.from.mockReset().mockImplementation(() => ({
    insert: (linha: unknown) => ({
      abortSignal: (prazo: AbortSignal) => {
        estado.prazo = prazo;
        return estado.insert(linha);
      },
    }),
  }));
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
      cachedTokens: 800,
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
      cached_tokens: 800,
      audio_segundos: null,
      caracteres: null,
      fallback_from: null,
      fallback_reason: null,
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

describe("uso que não pôde ser gravado", () => {
  it("banco que não responde: a gravação desiste no prazo e não segura a resposta", async () => {
    const prazo = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(prazo.signal);
    estado.insert.mockImplementationOnce(
      () =>
        new Promise((_, falhar) =>
          estado.prazo!.addEventListener("abort", () => falhar(new Error("prazo"))),
        ),
    );
    const gravando = usar(LOJA);
    await vi.waitFor(() => expect(estado.insert).toHaveBeenCalled());
    prazo.abort();
    await expect(gravando).resolves.toBeUndefined();
    expect(timeout).toHaveBeenCalledWith(5_000);
    timeout.mockRestore();
    await usar(LOJA);
    expect(marcas()).toHaveLength(1);
  });

  const usar = (shopId: string) =>
    registrarUsoDeIa({ shopId, userId: PESSOA, feature: "sofia_whatsapp", status: "ok" });
  const marcas = () => estado.insert.mock.calls.map((c) => c[0]).filter(Array.isArray);

  it("a próxima gravação que der certo leva a marca, com o estabelecimento e a hora da falta, uma vez só", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-30T23:00:00Z"), toFake: ["Date"] });
    try {
      estado.insert.mockResolvedValueOnce({ error: { message: "negado" } });
      await usar(LOJA);
      vi.setSystemTime(new Date("2026-12-02T10:00:00Z"));
      await usar("outra");
      await usar("outra");
    } finally {
      vi.useRealTimers();
    }
    expect(marcas()).toEqual([
      [
        {
          shop_id: LOJA,
          feature: "sofia_whatsapp",
          created_at: "2026-11-30T23:00:00.000Z",
          status: "error",
          error_message: "registro_perdido",
        },
      ],
    ]);
  });

  it("banco fora por muito tempo: um estabelecimento movimentado não toma o lugar dos outros", async () => {
    estado.insert.mockResolvedValue({ error: { message: "negado" } });
    for (let i = 0; i < 600; i++) await usar(LOJA);
    await usar("outra");
    estado.insert.mockResolvedValue({ error: null });
    await usar("terceira");
    expect(marcas()).toHaveLength(1);
    expect(new Set(marcas()[0].map((m: { shop_id: string }) => m.shop_id))).toEqual(
      new Set([LOJA, "outra"]),
    );
  });

  it.each([
    ["o banco recusa", () => estado.insert.mockResolvedValueOnce({ error: { message: "negado" } })],
    ["a conexão cai", () => estado.insert.mockRejectedValueOnce(new Error("sem conexão"))],
  ])(
    "se a marca também falha (%s), ela espera a próxima, e quem chamou não percebe",
    async (_, falhar) => {
      estado.insert.mockResolvedValueOnce({ error: { message: "negado" } });
      estado.insert.mockResolvedValueOnce({ error: null });
      falhar();
      await usar(LOJA);
      await expect(usar(LOJA)).resolves.toBeUndefined();
      await usar(LOJA);
      expect(marcas()).toHaveLength(2);
      expect(marcas()[1]).toEqual(marcas()[0]);
    },
  );
});

describe("somarConsumo", () => {
  it("soma os passos, com a parte lida do cache; o que o provedor não informou fica de fora", () => {
    const { consumo, onStepFinish } = somarConsumo();
    const passo = (inputTokens: number, cacheReadTokens?: number) =>
      onStepFinish({
        usage: { inputTokens, outputTokens: 1, inputTokenDetails: { cacheReadTokens } },
      } as unknown as Parameters<typeof onStepFinish>[0]);
    passo(100, 60);
    passo(50);
    expect(consumo).toMatchObject({ promptTokens: 150, completionTokens: 2, cachedTokens: 60 });
  });

  it.each([
    ["nada", undefined, { inputTokens: undefined, outputTokens: undefined }],
    ["um objeto vazio, que o SDK troca por zero", {}, { inputTokens: 0, outputTokens: 0 }],
  ])(
    "o provedor manda %s no 2º passo: a conta fica sem medida, nunca menor nem zero",
    (_, raw, sdk) => {
      const { consumo, onStepFinish } = somarConsumo();
      type Passo = Parameters<typeof onStepFinish>[0];
      const inteiro = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 };
      onStepFinish({
        usage: { inputTokens: 100, outputTokens: 10, raw: inteiro },
      } as unknown as Passo);
      onStepFinish({ usage: { ...sdk, raw } } as unknown as Passo);
      expect(consumo).toMatchObject({ promptTokens: null, completionTokens: null });
    },
  );

  it.each([
    ["dentro da saída", { prompt_tokens: 62, completion_tokens: 468, total_tokens: 530 }],
    ["só no total", { prompt_tokens: 62, completion_tokens: 171, total_tokens: 530 }],
  ])("raciocínio %s: a saída cobrada é a mesma", (_, raw) => {
    const { consumo, onStepFinish } = somarConsumo();
    // o SDK recalcula totalTokens como entrada + saída e guarda a resposta do provedor em raw
    const usage = {
      inputTokens: raw.prompt_tokens,
      outputTokens: raw.completion_tokens,
      totalTokens: raw.prompt_tokens + raw.completion_tokens,
      raw,
    };
    onStepFinish({ usage } as unknown as Parameters<typeof onStepFinish>[0]);
    onStepFinish({ usage } as unknown as Parameters<typeof onStepFinish>[0]);
    expect(consumo).toEqual({ promptTokens: 124, completionTokens: 936, totalTokens: 1060 });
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
