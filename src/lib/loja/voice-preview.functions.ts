// Server fn: gera um preview MP3 (base64) usando o perfil de voz selecionado.
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

/** Prévias por loja e por hora: cada uma chama a API de voz paga. */
const LIMITE_DE_PREVIAS_POR_HORA = 20;

const Schema = z.object({
  shopId: z.string().uuid(),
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
  .handler(async ({ data, context }) => {
    // só a dona, como a tela (Configurações é OWNER_ONLY), e com teto por loja: a prévia
    // gera áudio pago com texto livre
    const { exigirDonaDaLoja } = await import("./dona-da-loja.server");
    await exigirDonaDaLoja(context.supabase, context.userId, data.shopId);
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    const limite = await checkRateLimit(
      `voz:previa:loja:${data.shopId}`,
      LIMITE_DE_PREVIAS_POR_HORA,
      3600,
    );
    if (!limite.allowed) return { ok: false as const, error: "Limite de prévias por hora" };
    const { generateSpeechBase64 } = await import("../atendimento/tts.server");
    const text =
      data.text?.trim() ||
      "Olá! Sou a Sofia, sua atendente virtual. Posso agendar, remarcar e tirar suas dúvidas a qualquer hora.";
    const out = await generateSpeechBase64(text, {
      voice: voiceByProfile[data.profile],
      quem: { shopId: data.shopId, userId: context.userId },
    });
    if (!out) return { ok: false as const, error: "TTS indisponível" };
    return { ok: true as const, base64: out.base64, mimetype: out.mimetype };
  });
