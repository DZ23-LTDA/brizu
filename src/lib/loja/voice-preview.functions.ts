// Server fn: gera um preview MP3 (base64) usando o perfil de voz selecionado.
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

const Schema = z.object({
  profile: z.enum(["premium", "moderna", "tradicional"]),
  text: z.string().min(1).max(400).optional(),
});

const voiceByProfile: Record<string, string> = {
  premium: "sage",
  moderna: "alloy",
  tradicional: "verse",
};

export const previewVoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d) => Schema.parse(d))
  .handler(async ({ data }) => {
    const { generateSpeechBase64 } = await import("../atendimento/tts.server");
    const text =
      data.text?.trim() ||
      "Olá! Sou a Sofia, sua atendente virtual. Posso agendar, remarcar e tirar suas dúvidas a qualquer hora.";
    const out = await generateSpeechBase64(text, { voice: voiceByProfile[data.profile] });
    if (!out) return { ok: false as const, error: "TTS indisponível" };
    return { ok: true as const, base64: out.base64, mimetype: out.mimetype };
  });
