import { lerAmbiente } from "@/lib/config/ambiente.server";
/**
 * Email Service Central — Resend
 *
 * Único ponto de envio de email em todo o sistema.
 * Não importar diretamente em componentes (server-only).
 */

const RESEND_API = "https://api.resend.com/emails";

export interface SendEmailInput {
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  from?: string;
  replyTo?: string;
  tags?: { name: string; value: string }[];
}

export interface SendEmailResult {
  ok: boolean;
  id?: string;
  error?: string;
}

function getFrom(override?: string): string {
  return override || lerAmbiente("EMAIL_FROM") || "Brizu <onboarding@resend.dev>";
}

function getReplyTo(override?: string): string | undefined {
  return override || lerAmbiente("EMAIL_REPLY_TO") || undefined;
}

/**
 * Núcleo: envia via Resend HTTP API.
 * Use sempre que precisar disparar email.
 */
export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  const apiKey = lerAmbiente("RESEND_API_KEY");
  if (!apiKey) {
    return { ok: false, error: "RESEND_API_KEY não configurado" };
  }
  if (!input.html && !input.text) {
    return { ok: false, error: "html ou text é obrigatório" };
  }

  const body: Record<string, unknown> = {
    from: getFrom(input.from),
    to: Array.isArray(input.to) ? input.to : [input.to],
    subject: input.subject,
  };
  if (input.html) body.html = input.html;
  if (input.text) body.text = input.text;
  const replyTo = getReplyTo(input.replyTo);
  if (replyTo) body.reply_to = replyTo;
  if (input.tags?.length) body.tags = input.tags;

  try {
    const res = await fetch(RESEND_API, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!res.ok) {
      return { ok: false, error: data.message || `HTTP ${res.status}` };
    }
    return { ok: true, id: data.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
