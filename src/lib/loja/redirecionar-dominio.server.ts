/**
 * Domínio próprio da loja (PLANO-BRIZU 1.232): leva, com redirecionamento temporário, à página dela
 * no Brizu. Agendar, entrar e pagar ficam numa origem só.
 *
 * O destino sai do banco (apelido da loja) e de uma lista curta de caminhos; do pedido só passam os
 * utm_*. O host é o da URL, que o servidor monta do cabeçalho Host: o X-Forwarded-Host não conta
 * (quem fala direto com o app escreve o que quiser nele).
 */
import { isIP } from "node:net";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import { MARCA } from "@/lib/infra/marca";

const UTM = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"];
const DO_BRIZU = /(^|\.)(brizu\.com\.br|dz23\.com\.br|localhost)$/;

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

  let slug: string | null;
  try {
    const { data, error } = await supabaseAdmin.rpc("brizu_dominio_resolver", {
      _dominio: dominio,
    });
    if (error) {
      logger.warn("[dominio] não resolveu", { codigo: error.code });
      return null;
    }
    slug = data;
  } catch (e) {
    logger.warn("[dominio] não resolveu", { erro: e instanceof Error ? e.name : "desconhecido" });
    return null;
  }

  // nulo: ninguém provou este domínio; segue como qualquer outro endereço
  if (slug === null) return null;
  // vazio: já foi conferido e hoje não vale (plano, vitrine ou TXT), sem dizer qual
  if (slug === "") {
    return new Response("Endereço não disponível.", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  return new Response(null, {
    status: 302,
    headers: { location: destino(url, slug), "cache-control": "private, max-age=60" },
  });
}
