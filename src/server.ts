import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { comprimirResposta } from "@/lib/infra/compressao-http";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { isCanonicalHost } from "@/lib/infra/canonical-host";
import { MARCA } from "@/lib/infra/marca";
import { registrarNonceDoPedido } from "@/lib/infra/nonce-do-pedido";
import "./lib/infra/error-capture";

import { consumeLastCapturedError } from "./lib/infra/error-capture";
import { renderErrorPage } from "./lib/infra/error-page";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

/** O código da CSP do pedido em curso, para o roteador e a página o lerem. */
const nonceEmCurso = new AsyncLocalStorage<string>();
registrarNonceDoPedido(() => nonceEmCurso.getStore());

const HASHED_BUILD_ASSET = /^\/assets\//;
const PUBLIC_MEDIA_ASSET = /^\/(?:brand|images|marketing|screenshots)\//;
// Brizu: o endereço principal é sem www (src/lib/infra/marca.ts); www é redirecionado.
const REDIRECT_HOST = MARCA.hostWww;
const CANONICAL_ORIGIN = MARCA.origem;

function normalizeRequestHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, "").split(":")[0] ?? "";
}

/** O host original do pedido: o repassado pelo proxy de produção, senão o da URL. */
function requestHost(request: Request): string {
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0];
  return normalizeRequestHost(forwardedHost ?? new URL(request.url).host);
}

export function withCanonicalHostRedirect(request: Request): Response | null {
  const requestUrl = new URL(request.url);
  if (requestHost(request) !== REDIRECT_HOST) return null;

  const target = new URL(`${requestUrl.pathname}${requestUrl.search}`, CANONICAL_ORIGIN);
  return new Response(null, {
    status: 308,
    headers: {
      location: target.toString(),
      "cache-control": "public, max-age=86400",
    },
  });
}

// só um host, com porta opcional: nada de caminho, busca, espaço ou usuário
const VALOR_DE_HOST = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*\.?|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i;

/**
 * O hostname de um valor de host ("brizu.com.br:443", "[2001:db8::1]:3000"), pela
 * API URL, que entende os colchetes do IPv6. Valor que não é exatamente um host
 * ("brizu.com.br/preview", com espaço, vazio) vira "inválido": público e não
 * canônico, fica o noindex.
 */
function hostnameDe(valor: string): string {
  if (!VALOR_DE_HOST.test(valor.trim())) return "inválido";
  try {
    const nome = new URL(`http://${valor.trim()}`).hostname.toLowerCase().replace(/\.$/, "");
    return nome || "inválido";
  } catch {
    return "inválido";
  }
}

const IPV4_PRIVADO =
  /^(127|10)\.\d{1,3}\.\d{1,3}\.\d{1,3}$|^192\.168\.\d{1,3}\.\d{1,3}$|^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/;
// loopback, únicos locais (fc00::/7) e link-local (fe80::/10)
const IPV6_INTERNO = /^\[(::1|f[cd][0-9a-f]{0,2}:.*|fe[89ab][0-9a-f]?:.*)\]$/;

/**
 * Nome interno, que nunca é o endereço público de um site: o contêiner (nome sem
 * ponto), IPv4 de loopback ou privado, IPv6 de loopback, único local ou
 * link-local. Atrás do proxy de produção, o host da URL é desse tipo e quem diz o
 * host público é o X-Forwarded-Host. Qualquer outro IPv6 é público.
 */
function hostInterno(host: string): boolean {
  if (host.startsWith("[")) return IPV6_INTERNO.test(host);
  if (!host.includes(".")) return host !== "inválido";
  return IPV4_PRIVADO.test(host);
}

/**
 * O pedido chegou pelo host canônico? Todo host público que o pedido traz (o da
 * URL e o X-Forwarded-Host) tem de ser brizu.com.br, e ao menos um tem de vir.
 * Um X-Forwarded-Host forjado não tira o noindex de um preview: o host da URL do
 * preview é público e não é o canônico. Só um nome interno na URL (o contêiner
 * atrás do proxy) cede a palavra ao X-Forwarded-Host.
 */
function pedidoNoHostCanonico(request: Request): boolean {
  const daUrl = hostnameDe(new URL(request.url).host);
  // todos os itens de uma lista contam (um proxy pode acrescentar o host real)
  const repassado = request.headers.get("x-forwarded-host");
  const repassados = repassado === null ? [] : repassado.split(",").map(hostnameDe);
  const publicos = [daUrl, ...repassados].filter((h) => !hostInterno(h));
  return publicos.length > 0 && publicos.every((h) => isCanonicalHost(h));
}

/**
 * Fora do host canônico (previews, localhost, um proxy que pule o redirect do www),
 * o HTML vai com `X-Robots-Tag: noindex, nofollow`: só brizu.com.br é indexável.
 * É o servidor quem decide, pelo host do pedido (pedidoNoHostCanonico); o head da
 * página fica com uma só meta robots (a da rota). Um X-Robots-Tag que a rota já
 * tenha posto é mantido.
 */
export function withNonCanonicalNoindex(request: Request, response: Response): Response {
  if (pedidoNoHostCanonico(request)) return response;
  if (!(response.headers.get("content-type") ?? "").includes("text/html")) return response;
  if (response.headers.has("x-robots-tag")) return response;
  const headers = new Headers(response.headers);
  headers.set("x-robots-tag", "noindex, nofollow");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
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

/**
 * A página leva um código que só vale para ela (CSP): nenhum cache compartilhado
 * pode entregá-la a outra pessoa, e o navegador confere antes de reusar. Depois da
 * compressão, que não comprime resposta `private` (BREACH, compressao-http.ts).
 */
export function semCacheCompartilhado(response: Response): Response {
  if (!(response.headers.get("content-type") ?? "").includes("text/html")) return response;
  if (/\bno-store\b/i.test(response.headers.get("cache-control") ?? "")) return response;
  const headers = new Headers(response.headers);
  headers.set("cache-control", "private, no-cache");
  return recriar(response, headers);
}

export function withHtmlSecurityHeaders(response: Response, nonce?: string): Response {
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
   * curinga. Script embutido so roda com o codigo sorteado para esta resposta
   * (`nonce`); sem codigo, nenhum roda. `'unsafe-inline'` fica so em estilo.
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
    `script-src 'self'${nonce ? ` 'nonce-${nonce}'` : ""} https://accounts.google.com https://www.googletagmanager.com https://challenges.cloudflare.com`,
    "style-src 'self' https://accounts.google.com 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "frame-src https://accounts.google.com https://challenges.cloudflare.com",
    `img-src 'self' data: blob: https://img.logo.dev https://lh3.googleusercontent.com https://ssl.gstatic.com https://www.gstatic.com https://www.googletagmanager.com https://*.google-analytics.com${supabase ? ` ${supabase}` : ""}`,
    `connect-src 'self' https://api.dz23.com.br https://accounts.google.com https://challenges.cloudflare.com https://ssl.gstatic.com https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com${supabase ? ` ${supabase} ${supabase.replace(/^http/, "ws")}` : ""}`,
    // o áudio recebido no WhatsApp toca de um blob montado na própria página
    "media-src 'self' blob:",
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

    // domínio próprio de uma loja (1.232): vai para a página dela no Brizu
    try {
      const { redirecionarDominio } = await import("@/lib/loja/redirecionar-dominio.server");
      const daLoja = await redirecionarDominio(request);
      if (daLoja) return withHtmlSecurityHeaders(daLoja);
    } catch (error) {
      // falha aqui nunca derruba o site: o pedido segue como qualquer outro
      logger.error("dominio_proprio_falhou", { erro: resumoDoErro(error) });
    }

    try {
      const handler = await getServerEntry();
      const nonce = randomBytes(16).toString("base64");
      const response = await nonceEmCurso.run(nonce, () => handler.fetch(request, env, ctx));
      const normalized = await normalizeCatastrophicSsrResponse(response);
      // G6 item 9: HTML do SSR e JSON comprimidos aqui, sem depender do proxy
      // síncrono: uma falha ao montar a compressão cai no catch abaixo
      return semCacheCompartilhado(
        comprimirResposta(
          request,
          withHtmlSecurityHeaders(
            withNonCanonicalNoindex(request, withPublicCacheHeaders(request, normalized)),
            nonce,
          ),
        ),
      );
    } catch (error) {
      logger.error("SSR fetch failed", error);
      // página sem script nenhum: vai sem código, e a CSP então barra todo script embutido
      return semCacheCompartilhado(
        withHtmlSecurityHeaders(
          new Response(renderErrorPage(), {
            status: 500,
            headers: { "content-type": "text/html; charset=utf-8" },
          }),
        ),
      );
    }
  },
};
