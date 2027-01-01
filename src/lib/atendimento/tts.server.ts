import { logger } from "@/lib/infra/logger";
import { gatewayDaLovablePermitido, lerAmbiente } from "@/lib/config/ambiente.server";
import { avisarSeRespostaSemModelo } from "@/lib/sofia/ai/modelo-indisponivel.server";
import { type QuemUsa } from "@/lib/sofia/registro-de-uso-de-ia.server";
import { anotandoAChamada } from "@/lib/sofia/uso-de-fala.server";
// SERVER-ONLY. Text-to-Speech pelo gateway local e, na falta dele, pelo Lovable AI Gateway.
// Retorna o áudio MP3 em base64 — pronto para enviar via Evolution sendWhatsAppAudio.

/** Sai do ar em 06/01/2027 (roteiro de deploy, item 0.9). As substitutas têm outras vozes: trocar exige ouvir. */
const MODELO_DE_VOZ = "openai/gpt-4o-mini-tts";

interface TtsOptions {
  quem: QuemUsa;
  voice?: string; // alloy | ash | ballad | coral | echo | sage | shimmer | verse | marin | cedar
  instructions?: string;
}

/**
 * Prazos da voz (o gateway local e, se ele falhar, o provedor). A resposta da
 * Sofia com voz soma os dois no pior caso; a reserva do envio
 * (JANELA_DO_ENVIO_EM_ANDAMENTO_S) precisa ser maior.
 */
export const TTS_LOCAL_TIMEOUT_MS = 45_000;
export const TTS_PROVEDOR_TIMEOUT_MS = 45_000;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

async function generateWithLocalSpeech(
  input: string,
  voice: string | undefined,
  quem: QuemUsa,
): Promise<{ base64: string; mimetype: "audio/mpeg" } | null> {
  const baseUrl = lerAmbiente("SOFIA_SPEECH_URL")?.replace(/\/$/, "");
  const token = lerAmbiente("SOFIA_SPEECH_TOKEN");
  if (!baseUrl || !token) return null;
  const speedByProfile: Record<string, number> = {
    sage: 0.95,
    verse: 0.92,
    alloy: 1,
  };
  const alvo = { feature: "voz", provider: "local", model: "sofia-speech" } as const;
  try {
    return await anotandoAChamada(quem, alvo, async ({ medir, recusada }) => {
      const res = await fetch(`${baseUrl}/v1/audio/speech`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Speech-Token": token,
        },
        body: JSON.stringify({ input, speed: speedByProfile[voice ?? ""] ?? 1 }),
        signal: AbortSignal.timeout(TTS_LOCAL_TIMEOUT_MS),
      });
      if (!res.ok) {
        recusada(res.status);
        logger.warn("[tts] gateway local falhou", `status: ${res.status}`);
        return null;
      }
      const base64 = bytesToBase64(new Uint8Array(await res.arrayBuffer()));
      medir({ caracteres: input.length });
      return { base64, mimetype: "audio/mpeg" as const };
    });
  } catch (error) {
    logger.warn("[tts] gateway local indisponível", error);
    return null;
  }
}

/** Gera áudio MP3 a partir de texto. Retorna base64 (sem prefixo data:). */
export async function generateSpeechBase64(
  text: string,
  opts: TtsOptions,
): Promise<{ base64: string; mimetype: "audio/mpeg" } | null> {
  const input = text.trim().slice(0, 2000); // cap defensivo
  if (!input) return null;

  const localSpeech = await generateWithLocalSpeech(input, opts.voice, opts.quem);
  if (localSpeech) return localSpeech;

  const key = lerAmbiente("LOVABLE_API_KEY");
  if (!key || !gatewayDaLovablePermitido()) {
    logger.warn("[tts] nenhum provedor de voz disponível", {
      codigo: key ? "tts_lovable_sem_permissao" : "tts_sem_provedor",
    });
    return null;
  }

  const alvo = { feature: "voz", provider: "lovable", model: MODELO_DE_VOZ } as const;
  try {
    return await anotandoAChamada(opts.quem, alvo, async ({ medir, recusada }) => {
      const res = await fetch("https://ai.gateway.lovable.dev/v1/audio/speech", {
        method: "POST",
        // sem prazo, uma voz presa seguraria a resposta (e a reserva do envio) sem fim
        signal: AbortSignal.timeout(TTS_PROVEDOR_TIMEOUT_MS),
        headers: { "Lovable-API-Key": key, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: MODELO_DE_VOZ,
          input,
          voice: opts.voice || "alloy",
          response_format: "mp3",
          stream_format: "audio",
          instructions:
            opts.instructions ||
            "Fale em português brasileiro, com sotaque natural do Brasil. Tom caloroso, próximo e profissional, como uma recepcionista experiente. Ritmo natural de conversa, sem soar robótica. Pronuncie horários por extenso (ex.: 'quatorze horas' em vez de '14h').",
        }),
      });
      if (!res.ok) {
        recusada(res.status);
        await avisarSeRespostaSemModelo("lovable", MODELO_DE_VOZ, res);
        logger.warn("[tts] falhou", { codigo: "tts_lovable_recusou", status: res.status });
        return null;
      }
      const base64 = bytesToBase64(new Uint8Array(await res.arrayBuffer()));
      medir({ caracteres: input.length });
      return { base64, mimetype: "audio/mpeg" as const };
    });
  } catch (e) {
    logger.error("[tts] erro inesperado", e);
    return null;
  }
}
