// Phase 12 — Integration Hub: provider-agnostic config layer
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

export type ProviderKind =
  | "whatsapp"
  | "email"
  | "ai"
  | "ocr"
  | "storage"
  | "maps"
  | "analytics"
  | "payments"
  | "push"
  | "uploads"
  | "cep"
  | "cnpj"
  | "ibge"
  | "holidays"
  | "address"
  | "stt"
  | "tts"
  | "sms";

export type IntegrationStatus = {
  id: ProviderKind | string;
  label: string;
  connected: boolean;
  detail: string;
};

export type ProviderRow = {
  id: string;
  shop_id: string;
  kind: string;
  provider: string;
  enabled: boolean;
  is_default: boolean;
  config: Record<string, string | number | boolean | null>;
  secret_refs: Record<string, string>;
  last_status: string | null;
  last_checked_at: string | null;
  last_error: string | null;
  usage_count: number;
};

export const CATALOG: Record<
  ProviderKind,
  { provider: string; label: string; fields?: string[]; secrets?: string[] }[]
> = {
  whatsapp: [
    {
      provider: "evolution",
      label: "Evolution API (padrão)",
      fields: ["base_url", "instance"],
      secrets: ["api_key"],
    },
    {
      provider: "cloud_api",
      label: "WhatsApp Cloud API",
      fields: ["phone_number_id", "business_id"],
      secrets: ["access_token"],
    },
  ],
  email: [
    { provider: "resend", label: "Resend", secrets: ["api_key"] },
    {
      provider: "smtp",
      label: "SMTP",
      fields: ["host", "port", "user", "from"],
      secrets: ["password"],
    },
    { provider: "sendgrid", label: "SendGrid Free", secrets: ["api_key"] },
  ],
  ai: [
    { provider: "lovable", label: "Lovable AI (gateway, padrão)", fields: ["model"] },
    { provider: "openai", label: "OpenAI", fields: ["model"], secrets: ["api_key"] },
    { provider: "gemini", label: "Google Gemini", fields: ["model"], secrets: ["api_key"] },
    { provider: "groq", label: "Groq", fields: ["model"], secrets: ["api_key"] },
    { provider: "openrouter", label: "OpenRouter", fields: ["model"], secrets: ["api_key"] },
  ],
  ocr: [
    { provider: "mistral_ocr", label: "Mistral OCR", secrets: ["api_key"] },
    { provider: "google_vision", label: "Google Vision", secrets: ["api_key"] },
    { provider: "ocr_space", label: "OCR.Space", secrets: ["api_key"] },
  ],
  storage: [{ provider: "supabase", label: "Supabase Storage" }],
  uploads: [
    {
      provider: "cloudinary",
      label: "Cloudinary Free",
      fields: ["cloud_name", "preset"],
      secrets: ["api_key"],
    },
    { provider: "supabase", label: "Supabase Storage" },
  ],
  maps: [{ provider: "nominatim", label: "OpenStreetMap / Nominatim", fields: ["user_agent"] }],
  analytics: [
    { provider: "plausible", label: "Plausible", fields: ["domain"] },
    { provider: "posthog", label: "PostHog", fields: ["host"], secrets: ["api_key"] },
  ],
  payments: [
    { provider: "stripe", label: "Stripe" },
    { provider: "pix_manual", label: "PIX Manual", fields: ["chave"] },
  ],
  push: [
    {
      provider: "fcm",
      label: "Firebase Cloud Messaging",
      fields: ["project_id"],
      secrets: ["server_key"],
    },
  ],
  cep: [
    { provider: "brasilapi", label: "BrasilAPI" },
    { provider: "viacep", label: "ViaCEP" },
  ],
  cnpj: [{ provider: "brasilapi", label: "BrasilAPI" }],
  ibge: [{ provider: "brasilapi", label: "BrasilAPI" }],
  holidays: [{ provider: "brasilapi", label: "BrasilAPI" }],
  address: [{ provider: "viacep", label: "ViaCEP" }],
  stt: [
    { provider: "deepgram", label: "Deepgram", fields: ["model"], secrets: ["api_key"] },
    { provider: "whisper", label: "OpenAI Whisper", fields: ["model"], secrets: ["api_key"] },
    { provider: "gemini_speech", label: "Gemini Speech", fields: ["model"], secrets: ["api_key"] },
  ],
  tts: [
    {
      provider: "elevenlabs",
      label: "ElevenLabs",
      fields: ["voice_id", "model"],
      secrets: ["api_key"],
    },
    {
      provider: "gemini_tts",
      label: "Gemini TTS",
      fields: ["voice", "model"],
      secrets: ["api_key"],
    },
  ],
  sms: [
    {
      provider: "twilio",
      label: "Twilio",
      fields: ["account_sid", "from"],
      secrets: ["auth_token"],
    },
    { provider: "zenvia", label: "Zenvia", fields: ["from"], secrets: ["api_token"] },
  ],
};

export const listProviders = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ shop_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<ProviderRow[]> => {
    const { data: rows, error } = await context.supabase
      .from("integration_providers")
      .select("*")
      .eq("shop_id", data.shop_id)
      .order("kind");
    if (error) throw new Error(error.message);
    return (rows ?? []) as unknown as ProviderRow[];
  });
