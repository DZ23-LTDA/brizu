/**
 * O /sitemap.xml pronto, em memória (só no servidor).
 *
 * Montar o arquivo lê todos os estabelecimentos (cerca de 1 s com 10 mil), e robô de busca volta
 * muitas vezes. O XML vale 1 hora; depois disso o próximo pedido espera um novo, com uma montagem
 * por vez. Se o banco falhar ou demorar, sai o último arquivo completo, por até 24 horas; sem ele,
 * 503. Efeito: empresa nova leva até 1 hora para entrar no mapa, e a que saiu do ar fica nele por
 * até 1 hora (24 com o banco fora) — a página dela já responde 404 (src/routes/$slug.tsx).
 *
 * O domínio (siteOrigin) e a vertical (CURRENT_VERTICAL) são constantes do código, então há um
 * arquivo só e nada do pedido escolhe o que fica guardado.
 */
import { criarCacheDeLeitura } from "@/lib/comum/cache-de-leitura";
import { PAGINAS_FIXAS_DO_SITEMAP } from "@/lib/conteudo/paginas-fixas-do-sitemap";
import { siteOrigin } from "@/lib/conteudo/seo";
import { PUBLIC_BLOG_BRAND } from "@/lib/contracts/blog.contract";
import {
  type AvisoDoSitemap,
  cortarNoLimiteDeUrls,
  FalhaAoMontarSitemap,
  lerPostsDoBlog,
  MAXIMO_DE_POSTS,
  renderSitemapXml,
  type SitemapEntry,
} from "@/lib/marketplace/sitemap";
import { marketplaceSitemapEntries } from "@/lib/marketplace/sitemap.server";
import { limparTexto } from "@/lib/infra/limpar-dado-pessoal";

/** max-age do arquivo incompleto e do último arquivo bom: curto, para o completo voltar logo. */
const VALIDADE_CURTA_S = 300;
/** Quanto um pedido espera pela montagem antes de receber o último arquivo bom ou o 503. */
export const ESPERA_DO_SITEMAP_MS = 30_000;

export type SitemapMontado = { xml: string; degradado: boolean };

/** Posts publicados do blog. Específico deste produto, não do núcleo. */
async function blogEntries(): Promise<{ entradas: SitemapEntry[]; avisos: AvisoDoSitemap[] }> {
  const { supabase } = await import("@/integrations/supabase/client");
  const { data, error } = await supabase
    .from("blog_public_posts" as never)
    .select("slug, published_at, updated_at")
    .eq("brand", PUBLIC_BLOG_BRAND)
    // só post com página: o teto conta só esses (rascunho sem slug não esconde o corte)
    .not("slug", "is", null)
    .neq("slug", "")
    .order("published_at", { ascending: false })
    // um a mais que o teto: lerPostsDoBlog sabe se passou (corta e avisa)
    .limit(MAXIMO_DE_POSTS + 1);

  // só a falha do banco vira 503 (como as lojas); post fora do contrato fica
  // de fora e vira aviso
  // resposta nula sem erro também é falha de leitura (nada de 200 sem os posts)
  if (error || data == null) throw new FalhaAoMontarSitemap("os posts do blog");
  return lerPostsDoBlog(data);
}

/**
 * Lê lojas, cidades e posts e monta o arquivo.
 *
 * Falha REAL de banco lança (TEC-16): sitemap sem as lojas seria lido pelo buscador como "páginas
 * removidas". Dado ruim ou acima de um teto NÃO derruba o arquivo (decisão do orquestrador,
 * 2026-12-10): 503 repetido faz o buscador perder a indexação inteira. Sai o que cabe e é válido, e
 * cada corte vai para um log de erro estruturado (parte, motivo, quantos). Acima do máximo do
 * protocolo o arquivo é cortado (o índice de sitemaps, que publicaria todos, é pendência).
 */
export async function montarSitemap(): Promise<SitemapMontado> {
  const [loja, blog] = await Promise.all([marketplaceSitemapEntries(), blogEntries()]);
  const cortado = cortarNoLimiteDeUrls([
    ...PAGINAS_FIXAS_DO_SITEMAP,
    ...loja.entradas,
    ...blog.entradas,
  ]);
  const avisos = [...loja.avisos, ...blog.avisos, ...cortado.avisos];
  if (avisos.length > 0) {
    console.error("[sitemap] degradado: itens fora do arquivo", {
      avisos,
      publicadas: cortado.entradas.length,
    });
  }
  return {
    xml: renderSitemapXml(siteOrigin(), cortado.entradas),
    degradado: avisos.length > 0,
  };
}

const mensagem = (erro: unknown) =>
  limparTexto(erro instanceof Error ? erro.message : String(erro));

/** Quem responde o /sitemap.xml. Exportado para o teste, com relógio e montagem de mentira. */
export function criarRespostaDoSitemap({
  montar,
  agora,
}: {
  montar: () => Promise<SitemapMontado>;
  agora: () => number;
}): () => Promise<Response> {
  const cache = criarCacheDeLeitura<SitemapMontado>({
    ler: montar,
    agora,
    avisarFalha: (erro) =>
      console.error("[sitemap] lojas, cidades ou posts não carregaram", { erro: mensagem(erro) }),
    avisarDemora: () =>
      console.error("[sitemap] montagem lenta", { esperaMs: ESPERA_DO_SITEMAP_MS }),
    aoVencer: "esperar",
    esperaMs: ESPERA_DO_SITEMAP_MS,
    erroDeDemora: () => new Error("a montagem do sitemap passou da espera"),
    parcial: ({ degradado }) => degradado,
    parcialValeMs: VALIDADE_CURTA_S * 1000,
  });

  return async () => {
    try {
      const { valor, situacao, restaMs } = await cache.obter();
      // o que resta da validade, e não 1 hora cheia: quem guarda a resposta não soma outra hora
      const segundos =
        situacao === "ultima-boa" ? VALIDADE_CURTA_S : Math.max(1, Math.floor(restaMs / 1000));
      return new Response(valor.xml, {
        headers: {
          "Content-Type": "application/xml",
          "Cache-Control": `public, max-age=${segundos}`,
        },
      });
    } catch {
      // a causa (falha ou demora) já foi para o log, uma vez por montagem; 503 diz "volte depois"
      return new Response("Sitemap temporariamente indisponível.", {
        status: 503,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "Retry-After": "300",
        },
      });
    }
  };
}

export const responderSitemap = criarRespostaDoSitemap({ montar: montarSitemap, agora: Date.now });
