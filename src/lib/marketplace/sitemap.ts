/**
 * Entradas dinâmicas do sitemap (funções puras; a leitura no banco fica em
 * sitemap.server.ts, que só o servidor carrega).
 *
 * - Perfis (/<slug>): os perfis do catálogo com página, na regra da própria
 *   página (publicado, slug no formato da rota e único), só os indexáveis.
 * - Páginas de cidade (/buscar/<uf>/<cidade>) e de UF (/sou-cliente/uf/<uf>):
 *   da MESMA visão e do MESMO slug que a página usa para listar
 *   (public.marketplace_shops e city_slug, TEC-16). A UF publicada lista ao
 *   menos um negócio elegível; a cidade, ao menos LOJAS_MINIMAS_PARA_INDICE
 *   (G4), a mesma regra do noindex da página. Um perfil de catálogo ainda não
 *   agendável não conta para a cidade dele.
 * Tudo sai de UMA consulta no banco, num retrato só
 * (public.brizu_sitemap_do_marketplace, R22).
 */

import { citySlug } from "./verticals";
import { slugReservado } from "@/lib/loja/slugs-reservados";
import { cidadeIndexavel } from "./indice-de-cidades";

export type SitemapEntry = {
  path: string;
  lastmod?: string;
  changefreq?: "always" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "never";
  priority?: string;
};

/** Perfil do catálogo com página: publica /<slug>. */
export type MarketplaceSitemapRow = {
  slug: string | null;
  updated_at: string | null;
};

/** Par (UF, cidade) da vitrine elegível, com o número de lojas e a última atualização. */
export type MarketplaceLugarRow = {
  city_slug: string | null;
  state: string | null;
  lojas: number;
  updated_at: string | null;
};

export function buildMarketplaceSitemapEntries(
  rows: MarketplaceSitemapRow[],
  lugares: MarketplaceLugarRow[] = [],
): SitemapEntry[] {
  const out: SitemapEntry[] = [];
  const seen = new Set<string>();

  const add = (entry: SitemapEntry) => {
    if (seen.has(entry.path)) return;
    seen.add(entry.path);
    out.push(entry);
  };

  for (const row of rows) {
    // nome reservado (cadastro antigo) cairia numa página fixa do site: fora
    if (!row.slug || slugReservado(row.slug)) continue;
    const lastmod = row.updated_at?.slice(0, 10);
    add({
      path: `/${row.slug}`,
      ...(lastmod ? { lastmod } : {}),
      changefreq: "weekly",
      priority: "0.7",
    });
  }

  // G4: a cidade só entra com LOJAS_MINIMAS_PARA_INDICE lojas ativas ou mais
  // (a mesma regra do noindex da página); conta por UF + cidade, que é o que a
  // página /buscar/<uf>/<cidade> lista. A data é a da loja atualizada por último.
  const lojasPorCidade = new Map<string, number>();
  const ultimaDaCidade = new Map<string, string>();
  const ultimaDaUf = new Map<string, string>();
  const ufs: string[] = [];
  const cidades: string[] = [];
  for (const row of lugares) {
    // A página de UF compara o estado sem cortar espaços (ilike "sp"): só UF
    // gravada exatamente com duas letras publica URL, para a URL abrir com a loja.
    if (!row.state || !/^[A-Za-z]{2}$/.test(row.state)) continue;
    const uf = row.state.toLowerCase();
    const data = row.updated_at?.slice(0, 10);
    if (!ultimaDaUf.has(uf)) ufs.push(uf);
    guardarMaisRecente(ultimaDaUf, uf, data);
    const chave = chaveDaCidade(row);
    if (!chave) continue;
    if (!lojasPorCidade.has(chave)) cidades.push(chave);
    lojasPorCidade.set(chave, (lojasPorCidade.get(chave) ?? 0) + contagem(row.lojas));
    guardarMaisRecente(ultimaDaCidade, chave, data);
  }

  for (const uf of ufs) {
    const lastmod = ultimaDaUf.get(uf);
    add({
      path: `/sou-cliente/uf/${uf}`,
      ...(lastmod ? { lastmod } : {}),
      changefreq: "weekly",
      priority: "0.6",
    });
    for (const chave of cidades) {
      if (!chave.startsWith(`${uf}/`) || !cidadeIndexavel(lojasPorCidade.get(chave) ?? 0)) {
        continue;
      }
      const lastmodDaCidade = ultimaDaCidade.get(chave);
      add({
        path: `/buscar/${chave}`,
        ...(lastmodDaCidade ? { lastmod: lastmodDaCidade } : {}),
        changefreq: "weekly",
        priority: "0.7",
      });
    }
  }

  return out;
}

/** Número de lojas do par: inteiro positivo, ou nada conta (dado estranho não publica). */
function contagem(n: unknown): number {
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : 0;
}

/** Guarda a data (AAAA-MM-DD) mais recente da chave; sem data o mapa ainda marca a chave. */
function guardarMaisRecente(mapa: Map<string, string>, chave: string, data: string | undefined) {
  const atual = mapa.get(chave);
  if (data && (!atual || data > atual)) mapa.set(chave, data);
  else if (atual === undefined) mapa.set(chave, "");
}

/**
 * "<uf>/<cidade>" da loja, ou null: UF com exatamente duas letras e o slug do
 * banco no formato canônico (o que a página filtra; citySlug() só confere).
 */
function chaveDaCidade(row: MarketplaceLugarRow): string | null {
  if (!row.state || !/^[A-Za-z]{2}$/.test(row.state)) return null;
  const city = row.city_slug ?? "";
  if (!city || citySlug(city) !== city) return null;
  return `${row.state.toLowerCase()}/${city}`;
}

/** O sitemap não sai pela metade: leitura que falha vira erro (a rota responde 503). */
export class FalhaAoMontarSitemap extends Error {
  constructor(parte: string) {
    super(`sitemap: falha ao ler ${parte}`);
    this.name = "FalhaAoMontarSitemap";
  }
}

/** Máximo de URLs de um arquivo de sitemap (protocolo); acima disso, índice de sitemaps. */
export const LIMITE_DE_URLS = 50_000;

/**
 * Teto de perfis num arquivo: 40 mil, com margem de 10 mil para UFs, cidades
 * (o Brasil tem cerca de 5.570 municípios), páginas fixas e até 500 posts do
 * blog abaixo de LIMITE_DE_URLS. O banco devolve no máximo um a mais, que diz
 * "passou do teto": o sitemap sai com os primeiros e registra o corte (o
 * índice de sitemaps, que publicaria todos, é pendência).
 */
export const MAXIMO_DE_PERFIS = 40_000;

/**
 * Teto de pares (UF, cidade): 8.500 (o Brasil tem cerca de 5.570 municípios).
 * No pior caso (a página de UF aceita quaisquer duas letras: até 676 UFs),
 * perfis + cidades + UFs + páginas fixas + 500 posts ficam abaixo de
 * LIMITE_DE_URLS. O banco para de montar o JSON um par depois do teto.
 */
export const MAXIMO_DE_LUGARES = 8_500;

/** Teto de posts do blog num arquivo (a rota pede um a mais para saber se passou). */
export const MAXIMO_DE_POSTS = 500;

/** Slug que a página do perfil aceita (barber-catalog.server.ts: até 160, [a-z0-9-]). */
const SLUG_DA_PAGINA = /^[a-z0-9-]{1,160}$/;

/**
 * O que ficou de fora de um sitemap degradado: a parte, o motivo e quantos.
 * A rota grava um log de erro estruturado com a lista (painel da plataforma).
 */
export type AvisoDoSitemap = {
  parte: "perfis" | "cidades" | "posts" | "resposta" | "arquivo";
  motivo: "fora_do_contrato" | "acima_do_teto";
  descartados: number;
};

/** Aplica o teto e o contrato linha a linha: a linha ruim sai, o resto fica. */
function lerLista<T>(
  lista: unknown[],
  teto: number,
  parte: AvisoDoSitemap["parte"],
  ler: (item: unknown) => T | null,
  avisos: AvisoDoSitemap[],
): T[] {
  if (lista.length > teto) {
    // o banco devolve no máximo um a mais: "passou do teto", corta no teto
    avisos.push({ parte, motivo: "acima_do_teto", descartados: lista.length - teto });
  }
  const validos: T[] = [];
  let ruins = 0;
  for (const item of lista.slice(0, teto)) {
    const lido = ler(item);
    if (lido === null) ruins++;
    else validos.push(lido);
  }
  // nenhuma linha no contrato não é "uma linha ruim": é o contrato que mudou
  // (schema, serialização). Publicar a parte vazia com 200 seria lido pelo
  // buscador como remoção em massa; isso é falha, e a rota responde 503.
  if (validos.length === 0 && ruins > 0) {
    throw new FalhaAoMontarSitemap(`${parte} (nenhum item no contrato)`);
  }
  if (ruins > 0) avisos.push({ parte, motivo: "fora_do_contrato", descartados: ruins });
  return validos;
}

/**
 * Confere a resposta de brizu_sitemap_do_marketplace contra o contrato da
 * migração 2350 e a converte. Degrada, nunca derruba (decisão do orquestrador,
 * 2026-12-10: 503 repetido faz o buscador perder a indexação inteira): a linha
 * fora do contrato fica de fora, o que passa do teto é cortado, e cada corte
 * vira um aviso com contagem e motivo. A resposta inteira fora do formato, ou
 * uma lista sem NENHUMA linha no contrato, é falha (o contrato mudou): 503, que
 * preserva a indexação, em vez de 200 sem o marketplace.
 */
export function lerRespostaDoSitemap(dados: unknown): {
  perfis: MarketplaceSitemapRow[];
  lugares: MarketplaceLugarRow[];
  avisos: AvisoDoSitemap[];
} {
  const avisos: AvisoDoSitemap[] = [];
  const { perfis, lugares } = (objetoComChaves(dados, "lugares,perfis") ? dados : {}) as {
    perfis?: unknown;
    lugares?: unknown;
  };
  if (!Array.isArray(perfis) || !Array.isArray(lugares)) {
    throw new FalhaAoMontarSitemap("a resposta (fora do contrato)");
  }
  return {
    perfis: lerLista(perfis, MAXIMO_DE_PERFIS, "perfis", perfilDaFuncao, avisos),
    lugares: lerLista(lugares, MAXIMO_DE_LUGARES, "cidades", parDaFuncao, avisos),
    avisos,
  };
}

/** Objeto (não lista) com exatamente estas chaves, em ordem alfabética separadas por vírgula. */
function objetoComChaves(item: unknown, chaves: string): item is Record<string, unknown> {
  return (
    !!item &&
    typeof item === "object" &&
    !Array.isArray(item) &&
    Object.keys(item).sort().join(",") === chaves
  );
}

/** timestamptz em JSON, como o Postgres serializa: 2026-12-10T07:05:00.669507+00:00. */
const INSTANTE_DO_BANCO =
  /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

/** Data do banco válida (formato completo e dia que existe), ou null; o resto fica fora do contrato. */
function dataValida(v: unknown): v is string | null {
  if (v === null) return true;
  if (typeof v !== "string") return false;
  const m = INSTANTE_DO_BANCO.exec(v);
  if (!m || Number.isNaN(Date.parse(v))) return false;
  // o dia existe (2026-02-31 não): o calendário confere ano, mês e dia
  const [ano, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  return d.getUTCFullYear() === ano && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia;
}

function perfilDaFuncao(item: unknown): MarketplaceSitemapRow | null {
  if (!objetoComChaves(item, "atualizado,slug")) return null;
  const { slug, atualizado } = item;
  if (typeof slug !== "string" || !SLUG_DA_PAGINA.test(slug)) return null;
  if (!dataValida(atualizado)) return null;
  return { slug, updated_at: atualizado };
}

function parDaFuncao(item: unknown): MarketplaceLugarRow | null {
  if (!objetoComChaves(item, "atualizado,cidade,lojas,uf")) return null;
  const { uf, cidade, lojas, atualizado } = item;
  if (typeof uf !== "string" || !/^[a-z]{2}$/.test(uf)) return null;
  // cidade nula: a loja conta só para a UF (o slug da cidade não é canônico)
  if (cidade !== null && (typeof cidade !== "string" || !cidade || citySlug(cidade) !== cidade)) {
    return null;
  }
  if (typeof lojas !== "number" || !Number.isInteger(lojas) || lojas < 1) return null;
  if (!dataValida(atualizado)) return null;
  return { state: uf, city_slug: cidade, lojas, updated_at: atualizado };
}

/**
 * Posts do blog (blog_public_posts: slug, published_at, updated_at) no mesmo
 * contrato, também degradando: post fora do contrato fica de fora, o que passa
 * do teto (a rota pede um a mais) é cortado, e cada corte vira aviso. Post sem
 * slug não chega aqui: a rota já o filtra na consulta (assim o teto conta só
 * posts com página); se chegar, está fora do contrato (viraria /blog/, o índice).
 */
export function lerPostsDoBlog(dados: unknown): {
  entradas: SitemapEntry[];
  avisos: AvisoDoSitemap[];
} {
  const avisos: AvisoDoSitemap[] = [];
  if (!Array.isArray(dados)) throw new FalhaAoMontarSitemap("os posts do blog (fora do contrato)");
  const entradas = lerLista(dados, MAXIMO_DE_POSTS, "posts", postDoBlog, avisos);
  return { entradas, avisos };
}

function postDoBlog(item: unknown): SitemapEntry | null {
  if (!objetoComChaves(item, "published_at,slug,updated_at")) return null;
  const { slug, published_at, updated_at } = item;
  if (
    typeof slug !== "string" ||
    slug === "" ||
    !dataValida(published_at) ||
    !dataValida(updated_at)
  ) {
    return null;
  }
  const lastmod = (updated_at ?? published_at)?.slice(0, 10);
  return {
    // codificado: qualquer slug gravado abre /blog/$slug (um segmento só)
    path: `/blog/${encodeURIComponent(slug)}`,
    ...(lastmod ? { lastmod } : {}),
    changefreq: "monthly",
    priority: "0.7",
  };
}

/**
 * Corta as entradas no máximo de URLs de um arquivo (o protocolo recusa um
 * arquivo maior). As primeiras ficam: páginas fixas, perfis, UFs e cidades, blog.
 */
export function cortarNoLimiteDeUrls(entradas: SitemapEntry[]): {
  entradas: SitemapEntry[];
  avisos: AvisoDoSitemap[];
} {
  if (entradas.length <= LIMITE_DE_URLS) return { entradas, avisos: [] };
  return {
    entradas: entradas.slice(0, LIMITE_DE_URLS),
    avisos: [
      { parte: "arquivo", motivo: "acima_do_teto", descartados: entradas.length - LIMITE_DE_URLS },
    ],
  };
}

/** Escapa os cinco caracteres especiais do XML (o protocolo exige &amp; e cia. no <loc>). */
function escaparXml(texto: string): string {
  return texto
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** Serializa as entradas no XML do protocolo de sitemap. */
export function renderSitemapXml(baseUrl: string, entries: SitemapEntry[]): string {
  const urls = entries.map((e) =>
    [
      "  <url>",
      `    <loc>${escaparXml(`${baseUrl}${e.path}`)}</loc>`,
      e.lastmod ? `    <lastmod>${e.lastmod}</lastmod>` : null,
      e.changefreq ? `    <changefreq>${e.changefreq}</changefreq>` : null,
      e.priority ? `    <priority>${e.priority}</priority>` : null,
      "  </url>",
    ]
      .filter(Boolean)
      .join("\n"),
  );

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    "</urlset>",
  ].join("\n");
}
