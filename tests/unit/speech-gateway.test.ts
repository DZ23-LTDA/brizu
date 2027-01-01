import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { baixarMidiaDoWhatsApp, transcribeAudioBase64 } from "../../src/lib/atendimento/stt.server";
import { generateSpeechBase64 } from "../../src/lib/atendimento/tts.server";

const usos = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@/lib/sofia/registro-de-uso-de-ia.server", async (original) => ({
  ...(await original<typeof import("@/lib/sofia/registro-de-uso-de-ia.server")>()),
  registrarUsoDeIa: async (uso: Record<string, unknown>) => void usos.push(uso),
}));
const quem = { shopId: "loja-1", userId: null };

const originalEnv = { ...process.env };

describe("Sofia local speech gateway", () => {
  beforeEach(() => {
    process.env.SOFIA_SPEECH_URL = "http://dz23-speech:8090";
    process.env.SOFIA_SPEECH_TOKEN = "test-token";
    delete process.env.LOVABLE_API_KEY;
    delete process.env.DEEPGRAM_API_KEY;
    usos.length = 0;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("uses local STT before external providers", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ text: "Quero marcar um corte amanhã." }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const transcript = await transcribeAudioBase64(btoa("fake-audio"), "audio/ogg", quem);

    expect(transcript).toBe("Quero marcar um corte amanhã.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://dz23-speech:8090/v1/audio/transcriptions?language=pt");
    expect(init.headers).toMatchObject({
      "Content-Type": "audio/ogg",
      "X-Speech-Token": "test-token",
    });
  });

  it("falls back to Lovable STT when the local service is unavailable", async () => {
    process.env.LOVABLE_API_KEY = "lovable-test";
    process.env.AI_ALLOW_LOVABLE_FALLBACK = "true";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ choices: [{ message: { content: "Transcrição externa." } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const transcript = await transcribeAudioBase64(btoa("fake-audio"), "audio/ogg", quem);

    expect(transcript).toBe("Transcrição externa.");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each(["false", "", undefined])(
    "a chave da Lovable sem a permissão (%s): o áudio do cliente não sai para o gateway",
    async (permissao) => {
      process.env.LOVABLE_API_KEY = "lovable-test";
      if (permissao === undefined) delete process.env.AI_ALLOW_LOVABLE_FALLBACK;
      else process.env.AI_ALLOW_LOVABLE_FALLBACK = permissao;
      const fetchMock = vi.fn(async (_url: string) => new Response("fora", { status: 503 }));
      vi.stubGlobal("fetch", fetchMock);

      await expect(transcribeAudioBase64(btoa("audio"), "audio/ogg", quem)).resolves.toBeNull();
      expect(fetchMock.mock.calls.map(([url]) => new URL(url).host)).toEqual(["dz23-speech:8090"]);
    },
  );

  it("a Deepgram recebe o áudio com o pedido de não guardar", async () => {
    process.env.DEEPGRAM_API_KEY = "deepgram-test";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("fora", { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({ results: { channels: [{ alternatives: [{ transcript: "Oi" }] }] } }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(transcribeAudioBase64(btoa("audio"), "audio/ogg", quem)).resolves.toBe("Oi");
    const url = new URL(fetchMock.mock.calls[1]![0]);
    expect(url.host).toBe("api.deepgram.com");
    expect(url.searchParams.get("mip_opt_out")).toBe("true");
  });

  it("a recusa do provedor vai ao log com status e código, nunca com o corpo da resposta", async () => {
    Object.assign(process.env, {
      LOVABLE_API_KEY: "lovable-test",
      AI_ALLOW_LOVABLE_FALLBACK: "true",
      DEEPGRAM_API_KEY: "deepgram-test",
      EVOLUTION_API_KEY: "evolution-test",
      EVOLUTION_API_URL: "https://evolution.invalid",
    });
    const linhas: unknown[] = [];
    for (const nivel of ["log", "info", "warn", "error"] as const)
      vi.spyOn(console, nivel).mockImplementation((...a) => void linhas.push(a));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("o cliente disse: moro na rua tal", { status: 400 })),
    );

    await transcribeAudioBase64(btoa("audio"), "audio/ogg", quem);
    await baixarMidiaDoWhatsApp("conexao", { id: "m-1" }, "audio/ogg");
    await generateSpeechBase64("Resposta", { quem });
    const tudo = JSON.stringify(linhas);
    for (const codigo of [
      "stt_lovable_recusou",
      "stt_deepgram_recusou",
      "stt_midia_recusada",
      "tts_lovable_recusou",
    ])
      expect(tudo).toContain(codigo);
    expect(tudo).toContain("400");
    expect(tudo).not.toContain("rua tal");
  });

  it("uses local TTS and returns Evolution-compatible MP3 base64", async () => {
    const audio = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00]);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(audio, { status: 200, headers: { "Content-Type": "audio/mpeg" } }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await generateSpeechBase64("Olá, posso ajudar?", { voice: "sage", quem });

    expect(result).toEqual({ base64: "SUQzBAA=", mimetype: "audio/mpeg" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://dz23-speech:8090/v1/audio/speech");
    expect(JSON.parse(String(init.body))).toEqual({
      input: "Olá, posso ajudar?",
      speed: 0.95,
    });
  });

  it("a voz da resposta não vai à Lovable só com a chave, sem a permissão", async () => {
    process.env.LOVABLE_API_KEY = "lovable-test";
    delete process.env.AI_ALLOW_LOVABLE_FALLBACK;
    const fetchMock = vi.fn(async (_url: string) => new Response("fora", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(generateSpeechBase64("Ana, seu corte é às 14h", { quem })).resolves.toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).host)).toEqual(["dz23-speech:8090"]);
  });

  it("falls back to Lovable TTS when local synthesis fails", async () => {
    process.env.LOVABLE_API_KEY = "lovable-test";
    process.env.AI_ALLOW_LOVABLE_FALLBACK = "true";
    const audio = new Uint8Array([0x49, 0x44, 0x33]);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response(audio, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await generateSpeechBase64("Resposta por voz", { quem });

    expect(result).toEqual({ base64: "SUQz", mimetype: "audio/mpeg" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  const medida = { ...quem, status: "ok" };

  it("voz: anota os caracteres de cada provedor, nunca o texto", async () => {
    Object.assign(process.env, { LOVABLE_API_KEY: "k", AI_ALLOW_LOVABLE_FALLBACK: "true" });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response("fora", { status: 503 }))
        .mockResolvedValueOnce(new Response(new Uint8Array([1]), { status: 200 })),
    );
    await generateSpeechBase64("Resposta por voz", { quem });
    expect(usos).toEqual([
      expect.objectContaining({ provider: "local", status: "error" }),
      expect.objectContaining({ ...medida, feature: "voz", provider: "lovable", caracteres: 16 }),
    ]);
    expect(JSON.stringify(usos)).not.toContain("Resposta por voz");

    usos.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Uint8Array([1]), { status: 200 })),
    );
    await generateSpeechBase64("Oi", { quem });
    expect(usos).toEqual([expect.objectContaining({ provider: "local", caracteres: 2 })]);
  });

  it("transcrição: anota os segundos que a Deepgram informa e a chamada recusada como erro", async () => {
    Object.assign(process.env, {
      LOVABLE_API_KEY: "k",
      AI_ALLOW_LOVABLE_FALLBACK: "true",
      DEEPGRAM_API_KEY: "d",
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response("fora", { status: 503 }))
        .mockResolvedValueOnce(new Response("recusado", { status: 429 }))
        .mockResolvedValueOnce(
          Response.json({
            metadata: { duration: 12.5 },
            results: { channels: [{ alternatives: [{ transcript: "Oi" }] }] },
          }),
        ),
    );
    await expect(transcribeAudioBase64(btoa("audio"), "audio/ogg", quem)).resolves.toBe("Oi");
    expect(usos).toEqual([
      expect.objectContaining({ provider: "local", errorMessage: "HTTP 503" }),
      expect.objectContaining({
        ...quem,
        feature: "transcricao",
        provider: "lovable",
        status: "error",
        errorMessage: "HTTP 429",
      }),
      expect.objectContaining({ ...medida, provider: "deepgram", audioSegundos: 12.5 }),
    ]);
  });

  it("uma linha por chamada: resposta ilegível e recusa do servidor próprio saem como erro", async () => {
    process.env.DEEPGRAM_API_KEY = "d";
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response("fora", { status: 503 }))
        .mockResolvedValueOnce(new Response("isto não é JSON", { status: 200 })),
    );
    await expect(transcribeAudioBase64(btoa("audio"), "audio/ogg", quem)).rejects.toThrow();
    expect(usos).toEqual([
      expect.objectContaining({ provider: "local", status: "error", errorMessage: "HTTP 503" }),
      expect.objectContaining({
        provider: "deepgram",
        status: "error",
        errorMessage: "SyntaxError",
      }),
    ]);
  });
});
