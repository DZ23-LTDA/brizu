import { lerBytesAte } from "@/lib/infra/corpo-limitado";
import { logger } from "@/lib/infra/logger";
import { gatewayDaLovablePermitido, lerAmbiente } from "@/lib/config/ambiente.server";
import { avisarSeRespostaSemModelo } from "@/lib/sofia/ai/modelo-indisponivel.server";
import { saidaCobrada, type QuemUsa } from "@/lib/sofia/registro-de-uso-de-ia.server";
import { anotandoAChamada } from "@/lib/sofia/uso-de-fala.server";
// SERVER-ONLY. Speech-to-Text via Lovable AI Gateway (pt-BR), com fallback Deepgram.
// Usa Evolution /chat/getBase64FromMediaMessage para baixar o áudio (criptografado no WhatsApp).

const MODELO_DE_TRANSCRICAO_LOVABLE = "google/gemini-3-flash-preview";
const MODELO_DE_TRANSCRICAO_DEEPGRAM = "nova-2";

interface MessageKey {
  id?: string;
  remoteJid?: string;
  fromMe?: boolean;
}

async function evolutionFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const apiKey = lerAmbiente("EVOLUTION_API_KEY");
  const baseUrl = lerAmbiente("EVOLUTION_API_URL")?.replace(/\/$/, "");
  if (!apiKey || !baseUrl) throw new Error("evolution_not_configured");
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      apikey: apiKey,
      ...(init.headers ?? {}),
    },
  });
}

type MidiaBaixada =
  | { ok: true; base64: string; mimetype: string }
  /**
   * "nao_entregue": o provedor respondeu sem o arquivo. A Evolution dá 400 para mídia expirada,
   * apagada ou não achada, sem dizer qual; "falha": o resto.
   */
  | { ok: false; motivo: "nao_entregue" | "falha" };

/** Baixa mídia de uma mensagem via Evolution. `limite`: prazo e tamanho da resposta, para quem espera na tela. */
export async function baixarMidiaDoWhatsApp(
  instance: string,
  key: MessageKey,
  fallbackMime: string,
  limite?: { ms: number; bytes: number },
): Promise<MidiaBaixada> {
  try {
    const res = await evolutionFetch(
      `/chat/getBase64FromMediaMessage/${encodeURIComponent(instance)}`,
      {
        method: "POST",
        signal: limite && AbortSignal.timeout(limite.ms),
        body: JSON.stringify({ message: { key }, convertToMp4: false }),
      },
    );
    if (!res.ok) {
      logger.warn("[stt] getBase64FromMediaMessage falhou", {
        codigo: "stt_midia_recusada",
        status: res.status,
      });
      return { ok: false, motivo: res.status === 400 ? "nao_entregue" : "falha" };
    }
    const corpo = await lerBytesAte(res, limite?.bytes ?? Infinity);
    if (!corpo) return { ok: false, motivo: "falha" };
    const data = JSON.parse(new TextDecoder().decode(corpo)) as {
      base64?: string;
      mimetype?: string;
    };
    if (!data.base64) return { ok: false, motivo: "nao_entregue" };
    return { ok: true, base64: data.base64, mimetype: data.mimetype ?? fallbackMime };
  } catch (e) {
    logger.error("[stt] baixarMidiaDoWhatsApp erro", e);
    return { ok: false, motivo: "falha" };
  }
}

async function fetchAudioBase64(instance: string, key: MessageKey) {
  const midia = await baixarMidiaDoWhatsApp(instance, key, "audio/ogg");
  return midia.ok ? { base64: midia.base64, mimetype: midia.mimetype } : null;
}

function base64ToBytes(base64: string): ArrayBuffer {
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function transcribeWithLocalSpeech(
  base64: string,
  mimetype: string,
  quem: QuemUsa,
): Promise<string | null> {
  const baseUrl = lerAmbiente("SOFIA_SPEECH_URL")?.replace(/\/$/, "");
  const token = lerAmbiente("SOFIA_SPEECH_TOKEN");
  if (!baseUrl || !token) return null;
  const alvo = { feature: "transcricao", provider: "local", model: "sofia-speech" } as const;
  try {
    return await anotandoAChamada(quem, alvo, async ({ medir, recusada }) => {
      const res = await fetch(`${baseUrl}/v1/audio/transcriptions?language=pt`, {
        method: "POST",
        headers: {
          "Content-Type": mimetype || "audio/ogg",
          "X-Speech-Token": token,
        },
        body: base64ToBytes(base64),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) {
        recusada(res.status);
        logger.warn("[stt] gateway local falhou", `status: ${res.status}`);
        return null;
      }
      const data = (await res.json()) as { text?: string; duration?: number };
      medir({ audioSegundos: data.duration });
      const transcript = data.text?.trim();
      return transcript && transcript.length > 0 ? transcript : null;
    });
  } catch (error) {
    logger.warn("[stt] gateway local indisponível", error);
    return null;
  }
}

async function transcribeWithLovableAi(
  base64: string,
  mimetype: string,
  quem: QuemUsa,
): Promise<string | null> {
  const key = lerAmbiente("LOVABLE_API_KEY");
  if (!key || !gatewayDaLovablePermitido()) return null;
  const format = mimetype.includes("mpeg")
    ? "mp3"
    : mimetype.includes("mp4")
      ? "m4a"
      : mimetype.includes("wav")
        ? "wav"
        : mimetype.includes("webm")
          ? "webm"
          : mimetype.includes("aac")
            ? "aac"
            : mimetype.includes("flac")
              ? "flac"
              : "ogg";
  const alvo = {
    feature: "transcricao",
    provider: "lovable",
    model: MODELO_DE_TRANSCRICAO_LOVABLE,
  } as const;
  return anotandoAChamada(quem, alvo, async ({ medir, recusada }) => {
    const res = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
      method: "POST",
      headers: { "Lovable-API-Key": key, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: MODELO_DE_TRANSCRICAO_LOVABLE,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "Transcreva este áudio em português brasileiro. Retorne somente a transcrição, sem comentários.",
              },
              { type: "input_audio", input_audio: { data: base64, format } },
            ],
          },
        ],
      }),
    });
    if (!res.ok) {
      recusada(res.status);
      // sem o corpo da resposta: ele pode repetir o que o cliente disse
      await avisarSeRespostaSemModelo("lovable", MODELO_DE_TRANSCRICAO_LOVABLE, res);
      logger.warn("[stt] lovable ai falhou", { codigo: "stt_lovable_recusou", status: res.status });
      return null;
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    medir({
      promptTokens: data.usage?.prompt_tokens,
      completionTokens: data.usage && saidaCobrada(data.usage),
      totalTokens: data.usage?.total_tokens,
    });
    const transcript = data.choices?.[0]?.message?.content?.trim();
    return transcript && transcript.length > 0 ? transcript : null;
  });
}

/**
 * Transcreve áudio (base64) via Deepgram nova-2 com pt-BR. `mip_opt_out=true`: sem ele a
 * Deepgram guarda o áudio e a transcrição para melhorar os modelos dela
 * (developers.deepgram.com/trust-security/your-data).
 */
async function transcribeWithDeepgram(
  base64: string,
  mimetype: string,
  quem: QuemUsa,
): Promise<string | null> {
  const key = lerAmbiente("DEEPGRAM_API_KEY");
  if (!key) return null;
  const bytes = base64ToBytes(base64);
  const alvo = {
    feature: "transcricao",
    provider: "deepgram",
    model: MODELO_DE_TRANSCRICAO_DEEPGRAM,
  } as const;
  return anotandoAChamada(quem, alvo, async ({ medir, recusada }) => {
    const res = await fetch(
      `https://api.deepgram.com/v1/listen?model=${MODELO_DE_TRANSCRICAO_DEEPGRAM}&language=pt-BR&smart_format=true&punctuate=true&mip_opt_out=true`,
      {
        method: "POST",
        headers: { Authorization: `Token ${key}`, "Content-Type": mimetype || "audio/ogg" },
        body: bytes,
      },
    );
    if (!res.ok) {
      recusada(res.status);
      await avisarSeRespostaSemModelo("deepgram", MODELO_DE_TRANSCRICAO_DEEPGRAM, res);
      logger.warn("[stt] deepgram falhou", { codigo: "stt_deepgram_recusou", status: res.status });
      return null;
    }
    const data = (await res.json()) as {
      metadata?: { duration?: number };
      results?: { channels?: Array<{ alternatives?: Array<{ transcript?: string }> }> };
    };
    medir({ audioSegundos: data.metadata?.duration });
    const transcript = data.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim();
    return transcript && transcript.length > 0 ? transcript : null;
  });
}

/** Transcreve áudio já baixado, priorizando o gateway local e preservando fallbacks externos. */
export async function transcribeAudioBase64(
  base64: string,
  mimetype: string,
  quem: QuemUsa,
): Promise<string | null> {
  return (
    (await transcribeWithLocalSpeech(base64, mimetype, quem)) ??
    (await transcribeWithLovableAi(base64, mimetype, quem)) ??
    (await transcribeWithDeepgram(base64, mimetype, quem))
  );
}

/** Pipeline completo: baixa áudio do WhatsApp e transcreve. Retorna null em falha. */
export async function transcribeWhatsAppAudio(
  instance: string,
  key: MessageKey,
  quem: QuemUsa,
): Promise<string | null> {
  try {
    const audio = await fetchAudioBase64(instance, key);
    if (!audio) return null;
    return transcribeAudioBase64(audio.base64, audio.mimetype, quem);
  } catch (e) {
    logger.error("[stt] erro inesperado", e);
    return null;
  }
}
