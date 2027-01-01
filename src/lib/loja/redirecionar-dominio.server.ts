/**
 * Domínio próprio da loja (PLANO-BRIZU 1.232): leva, com redirecionamento temporário, à página dela
 * no Brizu. Agendar, entrar e pagar ficam numa origem só.
 *
 * O destino sai do banco (apelido da loja) e de uma lista curta de caminhos; do pedido só passam os
 * utm_*. O host é o da URL, que o servidor monta do cabeçalho Host: o X-Forwarded-Host não conta
 * (quem fala direto com o app escreve o que quiser nele).
 *
 * Nome inventado não vira consulta: o app guarda por um minuto a lista dos domínios provados e só
 * pergunta pela loja quando o host está nela. Assim ninguém é barrado por causa do que outro pediu.
 */
import { isIP } from "node:net";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import { MARCA } from "@/lib/infra/marca";

const UTM = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"];
const DO_BRIZU = /(^|\.)(brizu\.com\.br|dz23\.com\.br|localhost)$/;

const PRAZO_DO_BANCO_MS = 2_000;
const VALIDADE_DA_LISTA_MS = 60_000;
const ESPERA_APOS_FALHA_MS = 10_000;

/** domínios provados; `nomes` nulo: ainda não deu para ler */
let lista: { nomes: Set<string> | null; ate: number } = { nomes: null, ate: 0 };
let lendo: Promise<Set<string> | null> | null = null;

const resumo = (e: unknown) => ({ erro: e instanceof Error ? e.name : "desconhecido" });

/** Se não relê, vale a lista anterior e a próxima tentativa espera um pouco. */
async function lerLista(): Promise<Set<string> | null> {
  try {
    const { data, error } = await supabaseAdmin
      .rpc("brizu_dominios_conhecidos")
      .abortSignal(AbortSignal.timeout(PRAZO_DO_BANCO_MS));
    if (!error) {
      lista = { nomes: new Set(data), ate: Date.now() + VALIDADE_DA_LISTA_MS };
      return lista.nomes;
    }
    logger.warn("[dominio] lista não lida", { codigo: error.code });
  } catch (e) {
    logger.warn("[dominio] lista não lida", resumo(e));
  }
  lista = { nomes: lista.nomes, ate: Date.now() + ESPERA_APOS_FALHA_MS };
  return lista.nomes;
}

function dominiosProvados(): Promise<Set<string> | null> {
  if (lista.ate > Date.now()) return Promise.resolve(lista.nomes);
  lendo ??= lerLista().finally(() => {
    lendo = null;
  });
  return lendo;
}

/** A mesma resposta para inativo e para banco fora: não diz se há loja. */
const generica = (status: number, extra: Record<string, string> = {}) =>
  new Response("Endereço não disponível.", {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      ...extra,
    },
  });

/** O domínio que pode ser de uma loja, ou nulo (nome interno, endereço numérico ou do Brizu). */
function dominioDoPedido(url: URL): string | null {
  const host = url.hostname
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^www\./, "");
  if (!host.includes(".") || host.startsWith("[") || isIP(host) || DO_BRIZU.test(host)) return null;
  return host;
}

function destino(url: URL, slug: string): string {
  const apelido = encodeURIComponent(slug);
  const caminho = /^\/agendar\/?$/.test(url.pathname) ? `/agendar/${apelido}` : `/${apelido}`;
  const alvo = new URL(caminho, MARCA.origem);
  for (const nome of UTM) {
    const valor = url.searchParams.get(nome);
    if (valor) alvo.searchParams.set(nome, valor.slice(0, 200));
  }
  return alvo.toString();
}

export async function redirecionarDominio(request: Request): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const url = new URL(request.url);
  const dominio = dominioDoPedido(url);
  if (!dominio) return null;

  const indisponivel = () => generica(503, { "retry-after": "30" });
  const provados = await dominiosProvados();
  if (!provados) return indisponivel();
  if (!provados.has(dominio)) return null;

  let slug: string | null;
  try {
    const { data, error } = await supabaseAdmin
      .rpc("brizu_dominio_resolver", { _dominio: dominio })
      .abortSignal(AbortSignal.timeout(PRAZO_DO_BANCO_MS));
    if (error) {
      logger.warn("[dominio] não resolveu", { codigo: error.code });
      return indisponivel();
    }
    slug = data;
  } catch (e) {
    logger.warn("[dominio] não resolveu", resumo(e));
    return indisponivel();
  }

  // nulo: removido depois da leitura da lista; segue como qualquer outro endereço
  if (slug === null) return null;
  // vazio: já foi conferido e hoje não vale (plano, vitrine ou TXT), sem dizer qual
  if (slug === "") return generica(404);
  return new Response(null, {
    status: 302,
    headers: { location: destino(url, slug), "cache-control": "private, max-age=60" },
  });
}
