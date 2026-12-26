import { lerAmbiente } from "@/lib/config/ambiente.server";
/**
 * Email Service Central — Resend
 *
 * Único ponto de envio de email em todo o sistema.
 * Não importar diretamente em componentes (server-only).
 */

const RESEND_API = "https://api.resend.com/emails";

interface SendEmailInput {
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  from?: string;
  replyTo?: string;
  /** e-mail que não aceita resposta: não leva reply_to, nem o EMAIL_REPLY_TO do ambiente */
  semResposta?: boolean;
  tags?: { name: string; value: string }[];
  /** cabeçalhos extras (por exemplo List-Unsubscribe); o Resend os aceita no campo headers */
  headers?: Record<string, string>;
  /** o provedor não repete o envio com a mesma chave (Resend: vale 24 h; o corpo tem de ser o mesmo) */
  chaveDeIdempotencia?: string;
}

interface SendEmailResult {
  ok: boolean;
  id?: string;
  error?: string;
  /** resposta HTTP do provedor quando ele recusou */
  status?: number;
  /** nada chegou a ser enviado (configuração): pode tentar de novo */
  semEnvio?: boolean;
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
    return { ok: false, error: "RESEND_API_KEY não configurado", semEnvio: true };
  }
  if (!input.html && !input.text) {
    return { ok: false, error: "html ou text é obrigatório", semEnvio: true };
  }

  const body: Record<string, unknown> = {
    from: getFrom(input.from),
    to: Array.isArray(input.to) ? input.to : [input.to],
    subject: input.subject,
  };
  if (input.html) body.html = input.html;
  if (input.text) body.text = input.text;
  const replyTo = input.semResposta ? undefined : getReplyTo(input.replyTo);
  if (replyTo) body.reply_to = replyTo;
  if (input.tags?.length) body.tags = input.tags;
  if (input.headers && Object.keys(input.headers).length > 0) body.headers = input.headers;

  try {
    const res = await fetch(RESEND_API, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        ...(input.chaveDeIdempotencia ? { "Idempotency-Key": input.chaveDeIdempotencia } : {}),
      },
      body: JSON.stringify(body),
      // com chave de repetição dá para desistir de esperar: a próxima tentativa não duplica
      ...(input.chaveDeIdempotencia ? { signal: AbortSignal.timeout(10_000) } : {}),
    });
    const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!res.ok) {
      return { ok: false, error: data.message || `HTTP ${res.status}`, status: res.status };
    }
    return { ok: true, id: data.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
