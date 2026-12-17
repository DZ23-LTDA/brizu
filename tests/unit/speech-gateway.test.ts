import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transcribeAudioBase64 } from "../../src/lib/atendimento/stt.server";
import { generateSpeechBase64 } from "../../src/lib/atendimento/tts.server";

const originalEnv = { ...process.env };

describe("Sofia local speech gateway", () => {
  beforeEach(() => {
    process.env.SOFIA_SPEECH_URL = "http://dz23-speech:8090";
    process.env.SOFIA_SPEECH_TOKEN = "test-token";
    delete process.env.LOVABLE_API_KEY;
    delete process.env.DEEPGRAM_API_KEY;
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

    const transcript = await transcribeAudioBase64(btoa("fake-audio"), "audio/ogg");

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

    const transcript = await transcribeAudioBase64(btoa("fake-audio"), "audio/ogg");

    expect(transcript).toBe("Transcrição externa.");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("uses local TTS and returns Evolution-compatible MP3 base64", async () => {
    const audio = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00]);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(audio, { status: 200, headers: { "Content-Type": "audio/mpeg" } }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await generateSpeechBase64("Olá, posso ajudar?", { voice: "sage" });

    expect(result).toEqual({ base64: "SUQzBAA=", mimetype: "audio/mpeg" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://dz23-speech:8090/v1/audio/speech");
    expect(JSON.parse(String(init.body))).toEqual({
      input: "Olá, posso ajudar?",
      speed: 0.95,
    });
  });

  it("falls back to Lovable TTS when local synthesis fails", async () => {
    process.env.LOVABLE_API_KEY = "lovable-test";
    const audio = new Uint8Array([0x49, 0x44, 0x33]);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response(audio, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await generateSpeechBase64("Resposta por voz");

    expect(result).toEqual({ base64: "SUQz", mimetype: "audio/mpeg" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
