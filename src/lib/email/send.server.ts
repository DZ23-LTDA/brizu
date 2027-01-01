import { ehProducao, lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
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
  /** outro nome no remetente ("Loja via Brizu <...>"); o domínio tem de ser o do EMAIL_FROM */
  from?: string;
  replyTo?: string;
  /** e-mail que não aceita resposta: não leva reply_to, nem o EMAIL_REPLY_TO do ambiente */
  semResposta?: boolean;
  tags?: { name: string; value: string }[];
  /** cabeçalhos extras (por exemplo List-Unsubscribe); o Resend os aceita no campo headers */
  headers?: Record<string, string>;
  /** o provedor não repete o envio com a mesma chave (Resend: vale 24 h; o corpo tem de ser o mesmo) */
  chaveDeIdempotencia?: string;
  /** só com a chave acima: quanto esperar pelo provedor (padrão 10 s) */
  prazoMs?: number;
}

interface SendEmailResult {
  ok: boolean;
  id?: string;
  error?: string;
  /** resposta HTTP do provedor quando ele recusou; falha sem ela nem `semEnvio`: não dá para saber se saiu */
  status?: number;
  /** nome do erro do provedor: distingue recusas com o mesmo status */
  codigo?: string;
  /** nada chegou a ser enviado (configuração): pode tentar de novo */
  semEnvio?: boolean;
}

/**
 * O remetente. Em produção, só o domínio próprio (EMAIL_FROM): o endereço de teste do Resend não tem o
 * SPF, o DKIM nem o DMARC do Brizu, e ensinaria as pessoas a confiar num remetente que não é nosso.
 * Quem chama pode mudar o nome, nunca o domínio.
 */
function getFrom(pedido?: string): string | null {
  const doAmbiente = lerAmbiente("EMAIL_FROM");
  if (ehProducao() && (!doAmbiente || /@([^>\s]+\.)?resend\.dev\b/i.test(doAmbiente))) return null;
  const from = doAmbiente || "Brizu <onboarding@resend.dev>";
  if (!pedido) return from;
  const dominio = NOME_E_UM_ENDERECO.test(pedido) && dominioDoRemetente(pedido);
  return dominio && dominio === dominioDoRemetente(from) ? pedido : null;
}

/** Um nome sem sinais de endereço nem quebra de linha, e um endereço só: nada de segundo endereço no meio. */
const NOME_E_UM_ENDERECO = /^[^<>@,;:"\\\r\n]+ <[^<>@,;\s]+@[^<>@,;\s]+>$/;

/** O domínio do endereço de verdade, no fim do texto: um "@" dentro do nome não engana. */
const dominioDoRemetente = (r: string) => /@([^@<>\s]+)>?\s*$/.exec(r)?.[1]?.toLowerCase();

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

  const from = getFrom(input.from);
  if (!from) {
    logger.error(
      "[email] envio recusado: EMAIL_FROM ausente, de teste em produção ou de outro domínio",
    );
    return { ok: false, error: "EMAIL_FROM não configurado", semEnvio: true };
  }

  const body: Record<string, unknown> = {
    from,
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
      ...(input.chaveDeIdempotencia
        ? { signal: AbortSignal.timeout(input.prazoMs ?? 10_000) }
        : {}),
    });
    const data = (await res.json().catch(() => ({}))) as {
      id?: string;
      message?: string;
      name?: string;
    };
    if (!res.ok) {
      return {
        ok: false,
        error: data.message || `HTTP ${res.status}`,
        status: res.status,
        ...(typeof data.name === "string" ? { codigo: data.name } : {}),
      };
    }
    return { ok: true, id: data.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
