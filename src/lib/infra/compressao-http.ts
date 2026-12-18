/**
 * Compressão das respostas dinâmicas do servidor (G6 item 9, decisão b).
 *
 * Os arquivos públicos já saem pré-comprimidos pelo Nitro
 * (nitro.compressPublicAssets). Este módulo cuida do HTML do SSR e do JSON
 * público, para não depender do proxy de produção.
 *
 * BREACH: comprimir uma resposta que mistura segredo (token, dado da sessão)
 * com texto refletido do pedido vira um oráculo de tamanho. Por isso só se
 * comprime pedido ANÔNIMO: GET sem Authorization e sem cookie além dos de
 * análise do Google, resposta sem Set-Cookie e sem Cache-Control private. As server
 * functions (POST, com o token da sessão) ficam de fora. O SSR das páginas não
 * conhece a sessão (ela fica no navegador), então a página pública é comprimida.
 * Cookies de medição (_ga e afins) não identificam ninguém e são permitidos.
 *
 * Regras:
 * - brotli ou gzip pelo Accept-Encoding (o de maior q; empate, brotli; q=0
 *   recusa); sempre com `Vary: Accept-Encoding` somado ao que já existir;
 * - nunca: pedido com Authorization, com cookie fora dos de análise ou que não seja GET,
 *   resposta com Set-Cookie ou `private`, resposta já codificada,
 *   `no-transform`, SSE (text/event-stream), imagem/áudio/vídeo/fonte (tipos
 *   fora da lista), pedido com Range ou status diferente de 200;
 * - tamanho: com content-length, menos de 1 KB não é comprimido. Sem
 *   content-length (streaming) só HTML é comprimido, e desde o primeiro pedaço:
 *   esperar juntar 1 KB seguraria o SSR. No app nenhum HTML de página tem menos
 *   de 1 KB (a menor, /agendar, tem ~16 KB);
 * - o streaming do SSR continua: cada pedaço que chega é comprimido e
 *   liberado na hora (flush), em vez de esperar o fim da página.
 */
import { pipeline, Readable } from "node:stream";
import { constants, createBrotliCompress, createGzip } from "node:zlib";
import { logger } from "@/lib/infra/logger";

/** Abaixo disso o cabeçalho e o custo de CPU não compensam. */
export const TAMANHO_MINIMO = 1024;

/** Só texto: imagem, fonte, áudio e vídeo já vêm comprimidos. */
const TIPO_COMPRIMIVEL =
  /^(?:text\/(?:html|plain|css|xml|javascript|csv)|application\/(?:json|[a-z.+-]+\+json|javascript|xml|[a-z.+-]+\+xml|x-ndjson)|image\/svg\+xml)\b/i;

export type Codificacao = "br" | "gzip";

/**
 * Escolhe a codificação pelo Accept-Encoding: a de maior q entre br e gzip
 * (empate: br), nunca uma com q=0. `*` vale para as que não aparecem nomeadas.
 */
export function escolherCodificacao(acceptEncoding: string | null): Codificacao | null {
  if (!acceptEncoding) return null;
  const pesos = new Map<string, number>();
  for (const parte of acceptEncoding.split(",")) {
    const [nome, ...params] = parte.trim().toLowerCase().split(";");
    if (!nome) continue;
    let q = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*([0-9.]+)\s*$/.exec(p);
      if (m) q = Number(m[1]);
    }
    pesos.set(nome.trim(), Number.isFinite(q) ? q : 0);
  }
  const peso = (nome: Codificacao) => pesos.get(nome) ?? pesos.get("*") ?? 0;
  const br = peso("br");
  const gzip = peso("gzip");
  if (br <= 0 && gzip <= 0) return null;
  return br >= gzip ? "br" : "gzip";
}

/**
 * Cookies que NÃO identificam ninguém: só os de análise do Google, os mesmos que
 * src/lib/conta/consentimento.ts reconhece. Qualquer outro cookie no pedido tira a
 * compressão (lista do que é permitido, e não do que é proibido: um cookie de
 * sessão com nome novo não passa por anônimo).
 */
const COOKIE_PERMITIDO =
  /^(?:_ga|_ga_[A-Z0-9]{4,16}|_gid|_gat|_gat_(?:gtag_)?(?:UA|G)[-_A-Za-z0-9]{2,30}|_gcl_(?:au|aw|dc|gb|gf|gs|ha)|_dc_gtm_(?:UA|G)[-_A-Za-z0-9]{2,30})$/;

/** true quando o pedido não traz cookie nenhum além dos de análise. */
function soCookiesPermitidos(cookie: string | null): boolean {
  if (!cookie) return true;
  return (
    cookie
      // ";" é o separador; "," aparece quando um proxy junta cabeçalhos Cookie repetidos
      .split(/[;,]/)
      .map((c) => c.split("=")[0]?.trim() ?? "")
      .filter(Boolean)
      .every((nome) => COOKIE_PERMITIDO.test(nome))
  );
}

/**
 * Soma ao Vary o que decide a compressão (Accept-Encoding, Cookie e
 * Authorization) sem apagar o que já havia (ex.: Origin): um pedido com cookie de
 * fora da lista ou com token recebe a versão sem compressão, e um cache não pode
 * trocar uma pela outra. Custo conhecido: o Vary por Cookie separa o cache por
 * visitante (_ga é único); hoje o HTML não é guardado em CDN, então não pesa.
 */
function somarVary(headers: Headers): void {
  const atual = headers.get("vary") ?? "";
  const itens = atual
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const minusculos = itens.map((v) => v.toLowerCase());
  if (minusculos.includes("*")) return;
  for (const nome of ["Accept-Encoding", "Cookie", "Authorization"]) {
    if (!minusculos.includes(nome.toLowerCase())) itens.push(nome);
  }
  headers.set("vary", itens.join(", "));
}

/** A mesma resposta, só com o Vary somado (corpo intacto). */
function comVary(response: Response): Response {
  const headers = new Headers(response.headers);
  somarVary(headers);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function compressor(codificacao: Codificacao) {
  return codificacao === "br"
    ? createBrotliCompress({
        // qualidade média: resposta dinâmica, comprimida a cada pedido
        params: { [constants.BROTLI_PARAM_QUALITY]: 5 },
        flush: constants.BROTLI_OPERATION_FLUSH,
      })
    : createGzip({ level: 6, flush: constants.Z_SYNC_FLUSH });
}

/** Devolve a resposta comprimida, ou a mesma resposta quando não cabe comprimir. */
export function comprimirResposta(request: Request, response: Response): Response {
  if (request.method !== "GET" || request.headers.has("range")) return response;
  if (response.status !== 200 || !response.body) return response;

  // 1) a resposta pode ser comprimida?
  const h = response.headers;
  if (h.has("content-encoding") || h.has("set-cookie")) return response;
  if (/\b(?:no-transform|private)\b/i.test(h.get("cache-control") ?? "")) return response;

  const tipo = h.get("content-type") ?? "";
  if (/text\/event-stream/i.test(tipo) || !TIPO_COMPRIMIVEL.test(tipo.trim())) return response;

  const tamanho = h.get("content-length");
  if (tamanho !== null && Number(tamanho) < TAMANHO_MINIMO) return response;
  // streaming sem tamanho conhecido: só o HTML do SSR (ver o cabeçalho)
  if (tamanho === null && !/^text\/html\b/i.test(tipo.trim())) return response;

  // 2) o pedido é anônimo (BREACH)? Daqui em diante a decisão depende do
  // Authorization, do Cookie e do Accept-Encoding: toda saída leva o Vary.
  if (request.headers.has("authorization")) return comVary(response);
  if (!soCookiesPermitidos(request.headers.get("cookie"))) return comVary(response);

  const codificacao = escolherCodificacao(request.headers.get("accept-encoding"));
  if (!codificacao) return comVary(response);

  const headers = new Headers(h);
  headers.set("content-encoding", codificacao);
  headers.delete("content-length");
  somarVary(headers);
  // o corpo mudou de bytes: um ETag forte deixaria de valer
  const etag = headers.get("etag");
  if (etag && !etag.startsWith("W/")) headers.set("etag", `W/${etag}`);

  const origem = Readable.fromWeb(response.body as import("node:stream/web").ReadableStream);
  const zip = compressor(codificacao);
  // pipeline: erro de qualquer lado destrói os dois; cliente que desconecta
  // (cancelamento do corpo de saída destrói o zip) também cancela o SSR de origem
  pipeline(origem, zip, (erro) => {
    if (erro && erro.code !== "ERR_STREAM_PREMATURE_CLOSE") {
      logger.warn("[compressao-http] corpo interrompido", { motivo: erro.message });
    }
  });
  const corpo = Readable.toWeb(zip) as ReadableStream<Uint8Array>;

  return new Response(corpo, { status: response.status, statusText: response.statusText, headers });
}
