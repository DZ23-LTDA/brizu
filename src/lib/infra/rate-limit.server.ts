/**
 * Rate limiter server-only para endpoints públicos (/api/public/*).
 * Janela deslizante simples persistida em public.rate_limit_buckets via
 * RPC `rate_limit_check` (SECURITY DEFINER, restrita a service_role).
 *
 * FALHA FECHADA quando o banco não responde. O cabeçalho deste arquivo dizia
 * "falha aberta" e o código sempre fez o contrário (ver checkRateLimit) — a
 * documentação é que estava errada. O comportamento seguro é o que está no
 * código; a consequência real, que precisa estar escrita, é que banco
 * indisponível derruba TODOS os webhooks com 429.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { ehProducao, lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  retryAfter: number;
}

/**
 * Só confiamos em header de IP que o NOSSO proxy escreve.
 *
 * A versão anterior preferia `cf-connecting-ip` com o comentário "set by the
 * edge proxy and cannot be spoofed by the client". Isso vale quando há
 * Cloudflare na frente — e não há: este host serve por Traefik/Coolify, que
 * não escreve nem remove esse header. Ou seja, o cliente escrevia o próprio
 * identificador de balde:
 *
 *   curl -H 'cf-connecting-ip: <aleatório a cada request>'
 *
 * zerava o contador toda vez, anulando o rate limit de TODOS os webhooks.
 *
 * `TRUSTED_IP_HEADER` deixa isso explícito por ambiente. Sem ela, o padrão é
 * `x-forwarded-for` — que o Traefik escreve — e pegamos o ÚLTIMO salto, que é o
 * que o proxy adicionou; os anteriores vêm do cliente e não valem nada.
 */
export function getClientIp(request: Request): string {
  const headers = request.headers;

  const confiavel = lerAmbiente("TRUSTED_IP_HEADER")?.trim().toLowerCase();
  // Configurado mas ausente: a requisição não passou pelo proxy esperado.
  // NÃO cair para o XFF, que nesse caminho viria do próprio cliente.
  const ip = confiavel
    ? headers.get(confiavel)?.split(",")[0]!.trim()
    : headers.get("x-forwarded-for")?.split(",").at(-1)!.trim();
  if (ip) return ip;
  avisarEnderecoAusente();
  return "unknown";
}

let ultimoAvisoDeEndereco = -Infinity;

/**
 * Sem endereço, os limites por endereço não valem: um TRUSTED_IP_HEADER errado os
 * desligaria em silêncio. No máximo um erro por minuto, sem dado de quem pediu.
 */
function avisarEnderecoAusente(): void {
  if (!ehProducao() || Date.now() - ultimoAvisoDeEndereco < 60_000) return;
  ultimoAvisoDeEndereco = Date.now();
  logger.error("endereco_do_cliente_ausente", "confira o proxy e TRUSTED_IP_HEADER");
}

export async function checkRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
  /** Opcional: cancela a chamada (ex.: tempo limite de quem chamou). Cancelada = negado. */
  sinal?: AbortSignal,
): Promise<RateLimitResult> {
  try {
    const chamada = supabaseAdmin.rpc("rate_limit_check", {
      _key: key,
      _limit: limit,
      _window_seconds: windowSeconds,
    });
    const { data, error } = await (sinal ? chamada.abortSignal(sinal) : chamada);
    if (error || !data || !Array.isArray(data) || data.length === 0) {
      // SECURITY: Fail-closed for security-critical paths (handled by the caller if needed).
      // Standard endpoints now default to fail-closed.
      return { allowed: false, count: 0, retryAfter: 60 };
    }
    const row = data[0] as { allowed: boolean; current_count: number; retry_after: number };
    return {
      allowed: row.allowed,
      count: row.current_count,
      retryAfter: row.retry_after,
    };
  } catch {
    return { allowed: false, count: 0, retryAfter: 60 };
  }
}

/** Zera um contador, para quem o usa como marca de "já passou por aqui" e precisa desfazer. Não lança: o contador vence sozinho. */
export async function esquecerLimite(key: string, sinal: AbortSignal): Promise<void> {
  try {
    const { error } = await supabaseAdmin
      .from("rate_limit_buckets")
      .delete()
      .eq("key", key)
      .abortSignal(sinal);
    if (error) throw new Error(error.message);
  } catch (e) {
    logger.error("[limite] contador não zerado", e);
  }
}

export function tooManyRequests(retryAfter: number): Response {
  return new Response(JSON.stringify({ error: "rate_limit_exceeded", retry_after: retryAfter }), {
    status: 429,
    headers: {
      "Content-Type": "application/json",
      "Retry-After": String(Math.max(1, retryAfter)),
    },
  });
}
