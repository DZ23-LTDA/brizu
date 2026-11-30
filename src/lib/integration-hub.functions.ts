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

const UpsertInput = z.object({
  shop_id: z.string().uuid(),
  kind: z.string().min(1),
  provider: z.string().min(1),
  enabled: z.boolean().optional(),
  is_default: z.boolean().optional(),
  config: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
  secret_refs: z.record(z.string(), z.string()).optional(),
});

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

export const upsertProvider = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => UpsertInput.parse(d))
  .handler(async ({ data, context }) => {
    // If marking default, unset others of same kind
    if (data.is_default) {
      await context.supabase
        .from("integration_providers")
        .update({ is_default: false })
        .eq("shop_id", data.shop_id)
        .eq("kind", data.kind);
    }
    const { data: row, error } = await context.supabase
      .from("integration_providers")
      .upsert(
        {
          shop_id: data.shop_id,
          kind: data.kind,
          provider: data.provider,
          enabled: data.enabled ?? true,
          is_default: data.is_default ?? false,
          config: data.config ?? {},
          secret_refs: data.secret_refs ?? {},
        },
        { onConflict: "shop_id,kind,provider" },
      )
      .select()
      .single();
    if (error) throw new Error(error.message);
    return row;
  });

export const testProvider = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase
      .from("integration_providers")
      .select("*")
      .eq("id", data.id)
      .single();
    if (error || !row) throw new Error(error?.message ?? "not found");

    let status: "ok" | "error" = "ok";
    let detail = "Configuração presente.";
    try {
      const r = row as unknown as ProviderRow;
      if (r.kind === "cep" || r.kind === "address") {
        const res = await fetch("https://brasilapi.com.br/api/cep/v1/01001000");
        status = res.ok ? "ok" : "error";
        detail = `HTTP ${res.status}`;
      } else if (r.kind === "ai" && r.provider === "lovable") {
        status = process.env.LOVABLE_API_KEY ? "ok" : "error";
        detail = status === "ok" ? "Gateway disponível." : "LOVABLE_API_KEY ausente.";
      } else {
        const need = (r.secret_refs && Object.values(r.secret_refs)) || [];
        const missing = need.filter((n) => !process.env[n]);
        if (missing.length) {
          status = "error";
          detail = `Secrets faltando: ${missing.join(", ")}`;
        }
      }
    } catch (e) {
      status = "error";
      detail = e instanceof Error ? e.message : "falha";
    }

    await context.supabase
      .from("integration_providers")
      .update({
        last_status: status,
        last_checked_at: new Date().toISOString(),
        last_error: status === "error" ? detail : null,
      })
      .eq("id", data.id);

    return { status, detail };
  });

export const deleteProvider = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("integration_providers")
      .delete()
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const getIntegrationsStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async (): Promise<IntegrationStatus[]> => {
    // Legacy support for the overview screen
    const whatsapp: IntegrationStatus = {
      id: "whatsapp",
      label: "WhatsApp (Brizu Connect)",
      connected: !!process.env.DZ23_CONNECT_API_KEY,
      detail: process.env.DZ23_CONNECT_API_KEY ? "Hub acessível." : "Secret ausente.",
    };

    const email: IntegrationStatus = {
      id: "email",
      label: "E-mail transacional",
      connected: !!process.env.RESEND_API_KEY,
      detail: process.env.RESEND_API_KEY ? "Resend conectado." : "Configure RESEND_API_KEY.",
    };

    // a MESMA regra da fábrica (sem cópia): ambiente e chave como o pagamento usa,
    // inclusive a recusa de chave de outro ambiente
    const { ambienteStripe, chaveDaStripe, ErroConfigStripe } = await import("@/lib/stripe.server");
    let codigoStripe: string | null = null;
    try {
      // a mesma chave que checkout, webhook, Connect, cobrança e estorno usam
      chaveDaStripe(ambienteStripe());
    } catch (e) {
      // detalhe só no log do servidor; a tela mostra uma mensagem genérica
      codigoStripe = e instanceof ErroConfigStripe ? e.code : "STRIPE_ERRO";
      console.warn(`[integration-hub] Stripe sem configuração válida (${codigoStripe})`, e);
    }
    const payments: IntegrationStatus = {
      id: "payments",
      label: "Pagamentos (Stripe)",
      connected: !codigoStripe,
      detail: codigoStripe
        ? "Configuração da Stripe ausente ou inválida (detalhe no log do servidor)."
        : "Stripe conectado.",
    };

    const ai: IntegrationStatus = {
      id: "ai",
      label: "IA (Lovable AI Gateway)",
      connected: !!process.env.LOVABLE_API_KEY,
      detail: process.env.LOVABLE_API_KEY ? "Gateway ativo." : "LOVABLE_API_KEY ausente.",
    };

    return [whatsapp, email, payments, ai];
  });
