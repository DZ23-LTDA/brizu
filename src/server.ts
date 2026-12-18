import { comprimirResposta } from "@/lib/infra/compressao-http";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
import { MARCA } from "@/lib/infra/marca";
import "./lib/infra/error-capture";

import { consumeLastCapturedError } from "./lib/infra/error-capture";
import { renderErrorPage } from "./lib/infra/error-page";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

const HASHED_BUILD_ASSET = /^\/assets\//;
const PUBLIC_MEDIA_ASSET = /^\/(?:brand|images|marketing|screenshots)\//;
// Brizu: o endereço principal é sem www (src/lib/infra/marca.ts); www é redirecionado.
const REDIRECT_HOST = MARCA.hostWww;
const CANONICAL_ORIGIN = MARCA.origem;

function normalizeRequestHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, "").split(":")[0] ?? "";
}

export function withCanonicalHostRedirect(request: Request): Response | null {
  const requestUrl = new URL(request.url);
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0];
  const host = normalizeRequestHost(forwardedHost ?? requestUrl.host);
  if (host !== REDIRECT_HOST) return null;

  const target = new URL(`${requestUrl.pathname}${requestUrl.search}`, CANONICAL_ORIGIN);
  return new Response(null, {
    status: 308,
    headers: {
      location: target.toString(),
      "cache-control": "public, max-age=86400",
    },
  });
}

export function withPublicCacheHeaders(request: Request, response: Response): Response {
  if ((request.method !== "GET" && request.method !== "HEAD") || response.status !== 200) {
    return response;
  }

  const pathname = new URL(request.url).pathname;
  const headers = new Headers(response.headers);

  if (HASHED_BUILD_ASSET.test(pathname)) {
    headers.set("cache-control", "public, max-age=31536000, immutable");
  } else if (PUBLIC_MEDIA_ASSET.test(pathname)) {
    headers.set("cache-control", "public, max-age=2592000, stale-while-revalidate=86400");
  } else {
    return response;
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Origem (esquema + host + porta) do Supabase configurado, ou null se ausente/invalida. */
export function supabaseOrigem(): string | null {
  const url = import.meta.env.VITE_SUPABASE_URL || lerAmbiente("SUPABASE_URL");
  if (!url) return null;
  try {
    const origem = new URL(url);
    return origem.protocol === "https:" || origem.protocol === "http:" ? origem.origin : null;
  } catch {
    return null;
  }
}

/** Status que por regra não têm corpo: recriar com corpo lançaria erro. */
const SEM_CORPO = new Set([204, 205, 304]);

/** Cabeçalhos que valem para TODA resposta (página, JSON, arquivo, redirect). */
function cabecalhosGerais(headers: Headers): void {
  headers.set("x-content-type-options", "nosniff");
  // strict-origin: nem para o próprio site o caminho vai junto. A busca
  // (/sou-cliente?q=...) guarda texto livre no endereço; com o padrão do
  // navegador, uma página medida aberta a partir dela (link, aba nova) teria esse
  // endereço em document.referrer, e o GA4 o registra como page_referrer
  // (TEC-10). A origem continua indo (o CSRF do TanStack confere a origem).
  headers.set("referrer-policy", "strict-origin");
  // HSTS só quando o deploy liga de propósito (HSTS_ENABLED=true, depois de
  // confirmar que o domínio só é servido em https). O mesmo pacote de produção
  // roda em http nos testes internos: ligar só pelo NODE_ENV seria arriscado.
  // Sem includeSubDomains nem preload.
  if (lerAmbiente("HSTS_ENABLED") === "true") {
    headers.set("strict-transport-security", "max-age=31536000");
  } else {
    headers.delete("strict-transport-security");
  }
}

function recriar(response: Response, headers: Headers): Response {
  return new Response(SEM_CORPO.has(response.status) ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function withHtmlSecurityHeaders(response: Response): Response {
  // Status < 200 (ex.: 101 do websocket) não pode ser recriado: segue como veio.
  if (response.status < 200) return response;
  if (!(response.headers.get("content-type") ?? "").includes("text/html")) {
    // Arquivos, JSON, mídia e redirects: só os gerais (CSP é coisa de página).
    const gerais = new Headers(response.headers);
    cabecalhosGerais(gerais);
    return recriar(response, gerais);
  }
  const headers = new Headers(response.headers);
  /*
   * CSP COMPLETA para paginas HTML.
   *
   * Antes, quando a resposta nao trazia CSP, este ponto setava ** apenas **
   * `frame-ancestors 'none'` -- sem `script-src`, `frame-src` nem `connect-src`.
   * Isso tinha dois efeitos:
   *
   *   1. o Google Identity nao funcionava sob CSP restritiva (a diretiva que autoriza
   *      accounts.google.com simplesmente nao existia);
   *   2. a CSP nao restringia nada alem de frame -- uma CSP so com `frame-ancestors`
   *      nao e uma politica de conteudo, e so uma trava anti-clickjacking.
   *
   * As origens abaixo foram MEDIDAS no navegador, nao supostas: clicando em
   * "Entrar com Google" em adm.dz23.com.br, as conexoes reais foram
   * accounts.google.com (oauth2/v2/auth, v3/signin, _/bscframe, generate_204),
   * ssl.gstatic.com (imagens) e ldenvqayxdgxkiawcgqu.supabase.co (callback OAuth).
   *
   * `connect-src` lista o MENOR conjunto que cobre isso: sem `*`, sem dominio
   * curinga. `'unsafe-inline'` em script/style e necessario porque o runtime de SSR
   * injeta script e estilo inline -- restringir isso exige nonce por resposta, que
   * e uma mudanca maior e nao cabe aqui.
   *
   * Brizu: o endereco do Supabase NAO fica mais fixo aqui (era o projeto de nuvem
   * antigo). Vem da configuracao do build/servidor (`supabaseOrigem`), e entra em
   * connect-src (API e login; o realtime vai em ws:// ou wss://, listado à parte
   * porque o Chrome bloqueia ws://localhost mesmo com http://localhost liberado) e em
   * img-src (fotos assinadas do storage). Sem isso, qualquer outro Supabase --
   * inclusive o do Brizu na virada -- era bloqueado pelo navegador.
   */
  const supabase = supabaseOrigem();
  const CSP_PADRAO = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    // GTM/GA: só usados depois do aceite de cookies (src/lib/conta/consentimento.ts)
    "script-src 'self' https://accounts.google.com https://www.googletagmanager.com https://challenges.cloudflare.com 'unsafe-inline'",
    "style-src 'self' https://accounts.google.com 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "frame-src https://accounts.google.com https://challenges.cloudflare.com",
    `img-src 'self' data: blob: https://img.logo.dev https://lh3.googleusercontent.com https://ssl.gstatic.com https://www.gstatic.com https://www.googletagmanager.com https://*.google-analytics.com${supabase ? ` ${supabase}` : ""}`,
    `connect-src 'self' https://api.dz23.com.br https://accounts.google.com https://challenges.cloudflare.com https://ssl.gstatic.com https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com${supabase ? ` ${supabase} ${supabase.replace(/^http/, "ws")}` : ""}`,
    "manifest-src 'self'",
    "worker-src 'self'",
    // so quando o Supabase e https: em ambiente local (http://localhost) esta
    // diretiva reescreveria as chamadas para https e quebraria o login
    ...(supabase?.startsWith("http://") ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");

  const csp = headers.get("content-security-policy");
  if (!csp) headers.set("content-security-policy", CSP_PADRAO);
  else if (!/(?:^|;)\s*frame-ancestors\b/i.test(csp)) {
    headers.set("content-security-policy", `${csp.replace(/;?\s*$/, "")}; frame-ancestors 'none'`);
  }
  headers.set("x-frame-options", "DENY");
  cabecalhosGerais(headers);
  return recriar(response, headers);
}

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!body.includes('"unhandled":true') || !body.includes('"message":"HTTPError"')) {
    return response;
  }

  logger.error(
    "h3 swallowed SSR error",
    consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`),
  );
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    const canonicalRedirect = withCanonicalHostRedirect(request);
    if (canonicalRedirect) return withHtmlSecurityHeaders(canonicalRedirect);

    try {
      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      const normalized = await normalizeCatastrophicSsrResponse(response);
      // G6 item 9: HTML do SSR e JSON comprimidos aqui, sem depender do proxy
      // síncrono: uma falha ao montar a compressão cai no catch abaixo
      return comprimirResposta(
        request,
        withHtmlSecurityHeaders(withPublicCacheHeaders(request, normalized)),
      );
    } catch (error) {
      logger.error("SSR fetch failed", error);
      return withHtmlSecurityHeaders(
        new Response(renderErrorPage(), {
          status: 500,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
      );
    }
  },
};
