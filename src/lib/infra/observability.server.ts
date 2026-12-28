// Server-only observability helper: structured error logging + DB persistence.
// Use in catch blocks of payments, webhooks, agenda. Best-effort: never throws.
import { limparTexto, nomeDeCampoSensivel } from "@/lib/infra/limpar-dado-pessoal";
import { logger as baseLogger } from "@/lib/infra/logger";

const SENSITIVE_KEYS =
  /^(authorization|cookie|api[_-]?key|secret|token|password|cpf|cnpj|card|cvv|cvc|access_token|refresh_token|(client_|customer_|full_)?name|nome|phone|telefone|whatsapp|e?_?mail|birthday|text|texto|body|caption)$/i;

/** id (fica: diz qual linha falhou) ou número com ou sem pontuação: telefone, CPF, data */
const ID_OU_NUMERO = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\+?\(?\d[\d() ./-]{4,}\d/gi;
/** o que o banco e o JSON.parse citam vai até a última aspa ou parêntese: o texto pode ter aspas e linhas dentro */
const VALOR_CITADO =
  /(=|contains )\([\s\S]*\)|(:\s*)"[\s\S]*"|()"[\s\S]*"(?=(?:\.\.\.)? is not valid JSON)/g;
/** texto entre aspas; fica só o nome que vem logo depois do que ele é: column "x", reading 'y' */
const ENTRE_ASPAS =
  /(\b(?:column|constraint|index|relation|table|function|policy|type|schema|role|trigger|reading|setting) )?(["'`])((?:(?!\2)[\s\S])*)\2/g;
const NOME_TECNICO = /^[\w.$-]+$/;
/** acima disto a busca ficaria lenta, e o corte pode separar a aspa que abre da que fecha */
const TEXTO_MAXIMO = 4000;

/**
 * Tira o dado pessoal de um texto de erro. O banco e o JSON.parse citam o valor recusado na mensagem, e ele
 * pode ser o telefone ou a frase de um cliente. Limite: frase de cliente SEM aspas não tem como ser reconhecida.
 */
function mascararTexto(texto: string): string {
  const curto =
    texto.length > TEXTO_MAXIMO
      ? texto.slice(0, TEXTO_MAXIMO).replace(/["'`(][\s\S]*$/, "[texto longo]")
      : texto;
  // a limpeza única primeiro (e-mail, token, segredo de link); o que vem depois é mais estrito
  return limparTexto(curto)
    .replace(ID_OU_NUMERO, (m) =>
      m.length === 36 && /^[0-9a-f-]+$/i.test(m) && m.split("-").length === 5
        ? m
        : m.replace(/\D/g, "").length >= 6
          ? "[número]"
          : m,
    )
    .replace(VALOR_CITADO, (_m, antes = "", doisPontos = "") => `${antes}${doisPontos}[valor]`)
    .replace(ENTRE_ASPAS, (m, oQueE: string | undefined, aspas, dentro) =>
      oQueE && NOME_TECNICO.test(dentro) ? m : `${oQueE ?? ""}${aspas}[texto]${aspas}`,
    );
}

/** Só as linhas de onde o erro passou: a primeira parte da pilha repete a mensagem. */
function pilhaSemMensagem(pilha: string): string {
  return pilha
    .split("\n")
    .filter((linha) => /^\s+at\s.+:\d+:\d+\)?$/.test(linha))
    .map(mascararTexto)
    .join("\n");
}

function maskValue(v: unknown): unknown {
  if (v == null) return v;
  if (typeof v === "string") {
    if (v.length > 12 && /^[A-Za-z0-9._-]+$/.test(v)) return `${v.slice(0, 4)}…${v.slice(-2)}`;
    return mascararTexto(v);
  }
  if (Array.isArray(v)) return v.map(maskValue);
  if (typeof v === "object") return maskObject(v as Record<string, unknown>);
  return v;
}

function maskObject(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = SENSITIVE_KEYS.test(k) || nomeDeCampoSensivel(k) ? "[REDACTED]" : maskValue(v);
  }
  return out;
}

/** registrar nunca derruba a ação da pessoa: contexto que não monta sai marcado */
function contextoSeguro(contexto: Record<string, unknown>): Record<string, unknown> {
  try {
    return maskObject(contexto);
  } catch {
    return { contexto: "não montado" };
  }
}

type ErrorContext = {
  shopId?: string | null;
  userId?: string | null;
  payload?: unknown;
  extra?: Record<string, unknown>;
};

export async function reportError(
  scope: string,
  err: unknown,
  ctx: ErrorContext = {},
): Promise<void> {
  // aqui, e não em quem chama: um chamador novo já passa pela máscara, com o limite escrito nela (R64, LGPD)
  // nunca lança: o que não der para ler ou mascarar (ciclo, getter que falha) fica de fora e vai marcado
  let message = "[erro ilegível]";
  let stack: string | null = null;
  let safeContext: Record<string, unknown> = { contexto: "não montado" };
  try {
    message = mascararTexto(err instanceof Error ? err.message : String(err));
    stack = err instanceof Error && err.stack ? pilhaSemMensagem(err.stack) : null;
    safeContext = {
      ...(ctx.extra ? maskObject(ctx.extra) : {}),
      ...(ctx.payload !== undefined ? { payload: maskValue(ctx.payload) } : {}),
    };
  } catch {
    // o registro sai assim mesmo, com a mensagem e a pilha e o contexto marcado
  }

  // Always emit structured console log (picked up by worker logs).
  try {
    baseLogger.error(scope, {
      level: "error",
      scope,
      message,
      shop_id: ctx.shopId ?? null,
      user_id: ctx.userId ?? null,
      context: safeContext,
      stack,
    });
  } catch {
    baseLogger.error(scope, message);
  }

  // Best-effort persistence — never throw.
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("error_logs").insert({
      scope,
      message: message.slice(0, 2000),
      stack: stack ? stack.slice(0, 8000) : null,
      context: safeContext as never,
      shop_id: ctx.shopId ?? null,
      user_id: ctx.userId ?? null,
    });
  } catch {
    // swallow — observability must never break the caller
  }
}

/**
 * Structured logger with secret redaction. Server-only.
 * All output is JSON for ingestion by Cloudflare Worker logs.
 * Never logs tokens, OTP codes, service-role keys, cookies, or auth headers.
 */
export const logger = {
  info(scope: string, message: string, context: Record<string, unknown> = {}) {
    baseLogger.info(scope, {
      level: "info",
      scope,
      message,
      context: contextoSeguro(context),
      ts: new Date().toISOString(),
    });
  },
  warn(scope: string, message: string, context: Record<string, unknown> = {}) {
    baseLogger.warn(scope, {
      level: "warn",
      scope,
      message,
      context: contextoSeguro(context),
      ts: new Date().toISOString(),
    });
  },
  error(scope: string, err: unknown, context: ErrorContext = {}) {
    return reportError(scope, err, context);
  },
};
