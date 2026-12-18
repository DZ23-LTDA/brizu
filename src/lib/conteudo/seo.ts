/**
 * Metadados das páginas públicas.
 *
 * ARQUIVO COMPARTILHADO na estrutura, com a origem e o nome do site próprios de
 * cada produto. Nasceu no DZ23 Beleza durante a unificação do marketplace: aqui
 * cada rota montava `meta` na mão, e o canonical ficava a critério de quem
 * escrevesse a página — foi assim que `/sou-cliente/$cidade` ganhou canonical e
 * `/buscar` não.
 */

import { resolvePublicBrand } from "@/lib/conteudo/discoverability";
import { MARCA } from "@/lib/infra/marca";

/**
 * Texto de um `<script type="application/ld+json">`. O conteúdo vai cru para o
 * HTML: `JSON.stringify` sozinho deixa passar `</script>` vindo do cadastro da
 * empresa (nome, descrição, serviço) e fecharia a tag. `<`, `>` e `&` viram
 * escapes unicode (o JSON continua igual para o Google e as IAs).
 */
export function jsonLdSeguro(dados: unknown): string {
  return JSON.stringify(dados)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** Origem pública do site, para canonical e og:url absolutos. */
export function siteOrigin(): string {
  // Regra: SEO (canonical, og:url, sitemap, RSS, llms) usa SEMPRE o domínio
  // canônico fixo da marca — também porque head() roda no servidor E no navegador
  // e tem de dar o mesmo valor nos dois lados. URL OPERACIONAL (retorno de
  // pagamento, webhook, lembretes, avaliação) usa origemDoSite(), que lê o ambiente.
  return MARCA.origem;
}

export type SeoInput = {
  title: string;
  description: string;
  /** Caminho iniciado por `/`. */
  path: string;
  image?: string;
  /** `true` mantém a página fora do índice (listagens filtradas, por exemplo). */
  noindex?: boolean;
  /**
   * Página canônica, quando é outra (caminho iniciado por `/`). Ex.: o fluxo
   * /agendar/<empresa> aponta para a página da empresa /<empresa>.
   */
  canonicalPath?: string;
};

export const PRIVATE_ROBOTS_DIRECTIVE = "noindex,nofollow,noarchive,nosnippet";

export function seoMeta(input: SeoInput) {
  // og:url é o endereço desta página (a prévia compartilhada leva até ela);
  // o canonical pode apontar para outra (canonicalPath).
  const url = `${siteOrigin()}${input.path}`;
  const canonical = `${siteOrigin()}${input.canonicalPath ?? input.path}`;
  const brand = resolvePublicBrand(siteOrigin(), "barber");
  // og:image e twitter:image têm de ser URL absoluta: caminho "/..." recebe a origem
  const image = input.image
    ? input.image.startsWith("/")
      ? `${siteOrigin()}${input.image}`
      : input.image
    : `${brand.origin}/assets/og-brizu.png`;
  // O título já costuma terminar com a marca ("… | Brizu" ou "Brizu — …"):
  // não repete ("Brizu — Brizu — …").
  const textoAlternativo = input.title.includes(brand.name)
    ? input.title
    : `${brand.name} — ${input.title}`;
  const meta: Array<Record<string, string>> = [
    { title: input.title },
    { name: "description", content: input.description },
    { property: "og:site_name", content: brand.name },
    { property: "og:locale", content: "pt_BR" },
    { property: "og:title", content: input.title },
    { property: "og:description", content: input.description },
    { property: "og:type", content: "website" },
    { property: "og:url", content: url },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: input.title },
    { name: "twitter:description", content: input.description },
    { property: "og:image", content: image },
    { property: "og:image:alt", content: textoAlternativo },
    { name: "twitter:image", content: image },
    { name: "twitter:image:alt", content: textoAlternativo },
    {
      name: "robots",
      content: input.noindex
        ? "noindex,follow"
        : "index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1",
    },
  ];
  return { meta, links: [{ rel: "canonical", href: canonical }] };
}

/** Metadados para painéis, autenticação e URLs com tokens ou estado transitório. */
export function privatePageMeta(title: string, description?: string) {
  return {
    meta: [
      { title },
      ...(description ? [{ name: "description", content: description }] : []),
      { name: "robots", content: PRIVATE_ROBOTS_DIRECTIVE },
      { name: "googlebot", content: PRIVATE_ROBOTS_DIRECTIVE },
    ],
  };
}
