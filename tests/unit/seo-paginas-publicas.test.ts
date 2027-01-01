/**
 * D7 (encontrabilidade): validação automática do JSON-LD e dos metadados das
 * páginas públicas — home, planos, funcionalidades, página da empresa e fluxo
 * /agendar.
 *
 * Lê o `head()` de cada rota (é ele que vira o `<head>` do SSR) e junta com o
 * `head()` da raiz pela mesma regra do TanStack Router (headContentUtils: o
 * título e cada `name`/`property` da rota mais funda valem; os `link` se
 * somam). As regras ficam em tests/support/regras-seo.ts, as mesmas do e2e
 * tests/e2e/seo-head.spec.ts, que confere o HTML servido pelo build.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { PLAN_TIERS, STRIPE_CATALOG } from "@/data/stripe-catalog";
import { PAGINAS_FIXAS_DO_SITEMAP } from "@/lib/conteudo/paginas-fixas-do-sitemap";
import { MARCA } from "@/lib/infra/marca";
import type { BarberCatalogProfile } from "@/lib/loja/barber-catalog.server";
// Imports estáticos de propósito: a carga a frio das rotas é lenta e não pode
// contar no limite de 5 s do primeiro teste que as usa.
import { Route as RaizRoute } from "@/routes/__root";
import { Route as HomeRoute } from "@/routes/index";
import { Route as PlanosRoute } from "@/routes/planos";
import { Route as FuncionalidadesRoute } from "@/routes/funcionalidades";
import { Route as LojaRoute } from "@/routes/$slug";
import { Route as AgendarRoute } from "@/routes/agendar.$shopSlug";
import { Route as BlogRoute } from "@/routes/blog.index";
import { Route as PostRoute } from "@/routes/blog.$slug";
import { Route as ContatoRoute } from "@/routes/contato";
import {
  casaRegra,
  conferirIndexacao,
  conferirJsonLd,
  conferirMetadados,
  conferirUnicidade,
  robotsPermite,
  tiposDe,
  type CabecaLida,
  type ContextoSeo,
  type Objeto,
  type PaginaLida,
  type Resultado,
} from "../support/regras-seo";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

type Meta = Record<string, string>;
type Cabeca = {
  meta?: Array<Meta | undefined>;
  links?: Array<Record<string, string> | undefined>;
  scripts?: Array<{ type?: string; children?: string } | undefined>;
};

const ORIGEM = MARCA.origem;
const CTX: ContextoSeo = {
  origem: ORIGEM,
  precosDosPlanos: PLAN_TIERS.map((t) => STRIPE_CATALOG[t].prices.monthly.amountCents / 100),
};
const ROBOTS = readFileSync("public/robots.txt", "utf8");
const NO_SITEMAP = new Set(PAGINAS_FIXAS_DO_SITEMAP.map((e) => e.path));

// ---------------------------------------------------------------- fixtures

/** Empresa publicada, reivindicada e indexável, com tudo preenchido. */
const LOJA: BarberCatalogProfile = {
  profile_id: "00000000-0000-4000-8000-000000000001",
  pre_registration_id: null,
  shop_id: "00000000-0000-4000-8000-000000000002",
  slug: "studio-bela-forma",
  name: "Studio Bela Forma",
  // "<" e "&" do cadastro: o JSON-LD não pode fechar a tag <script>
  description: "Corte, barba e manicure na Asa Sul. <b>Sem fila</b> & com café.",
  address: "SQS 308, Bloco C, loja 12",
  neighborhood: "Asa Sul",
  city: "Brasília",
  state: "DF",
  phone: "+55 61 3344-5566",
  services: [
    { nome: "Corte masculino", valor_centavos: 5000, duracao_min: 30 },
    { nome: "Manicure", valor_centavos: 4000, duracao_min: 45 },
    { nome: "Avaliação" },
  ],
  opening_hours: {
    mon: { open: "09:00", close: "19:00", closed: false },
    sun: { open: "", close: "", closed: true },
  },
  image_path: "loja/capa.webp",
  image_url: "https://supabase.brizu.com.br/storage/v1/object/sign/capa.webp?token=x",
  claim_state: "CLAIMED",
  published: true,
  booking_enabled: true,
  seo_indexable: true,
  source_kind: "SHOP",
  updated_at: "2026-12-01T10:00:00Z",
  payment_methods: ["pix", "cartao_credito"],
  ramos: ["barbearia", "nails"],
  latitude: -15.812,
  longitude: -47.896,
  instagram_url: "https://instagram.com/belaforma",
};

/** Post publicado do blog, como a view blog_public_posts devolve. */
const POST = {
  id: "00000000-0000-4000-8000-000000000010",
  slug: "como-reduzir-faltas",
  title: "Como reduzir faltas na agenda",
  excerpt: "Lembrete no WhatsApp e sinal via Pix contra falta sem aviso.",
  content_md: "Texto do artigo.",
  cover_url: "/assets/og-brizu.png",
  og_image_url: null,
  seo_title: null,
  seo_description: null,
  author_name: "Equipe Brizu",
  published_at: "2026-11-30T12:00:00+00:00",
  updated_at: "2026-12-02T09:30:00+00:00",
  reading_minutes: 4,
  category_id: null,
  category: null,
  tags: [],
};

/** Na view, datas e autor podem vir nulos. */
type PostPublico = Omit<typeof POST, "published_at" | "updated_at" | "author_name"> & {
  published_at: string | null;
  updated_at: string | null;
  author_name: string | null;
};

function paginaDoPost(post: PostPublico, nome = "post"): PaginaLida {
  return {
    nome,
    path: `/blog/${post.slug}`,
    canonical: `/blog/${post.slug}`,
    exigeIndex: true,
    cabeca: juntar(
      cabecaDaRaiz(),
      cabecaDe(PostRoute, { loaderData: post, params: { slug: post.slug } }),
    ),
  };
}

// ---------------------------------------------------------------- leitura do head

function cabecaDaRaiz(): Cabeca {
  const head = RaizRoute.options.head as unknown as (ctx: unknown) => Cabeca;
  return head({ matches: [] });
}

function cabecaDe(rota: { options: { head?: unknown } }, ctx: unknown = {}): Cabeca {
  const head = rota.options.head as ((c: unknown) => Cabeca) | undefined;
  if (!head) throw new Error("rota sem head()");
  return head(ctx);
}

/** A mesma junção do TanStack Router (raiz primeiro, rota por último). */
function juntar(...cabecas: Cabeca[]): CabecaLida {
  const metas = cabecas.map((c) => c.meta ?? []);
  let titulo: string | undefined;
  const porAtributo = new Map<string, string>();
  for (let i = metas.length - 1; i >= 0; i--) {
    const lista = metas[i]!;
    for (let j = lista.length - 1; j >= 0; j--) {
      const m = lista[j];
      if (!m) continue;
      if (m.title) {
        titulo ??= m.title;
        continue;
      }
      const atributo = m.name ?? m.property;
      if (atributo && !porAtributo.has(atributo)) porAtributo.set(atributo, m.content ?? "");
    }
  }
  const links = cabecas.flatMap((c) => c.links ?? []).filter(Boolean) as Array<
    Record<string, string>
  >;
  const jsonLd = cabecas
    .flatMap((c) => c.scripts ?? [])
    .filter((s) => s?.type === "application/ld+json")
    .map((s) => s?.children);
  return {
    titulo,
    meta: porAtributo,
    canonicos: links.filter((l) => l.rel === "canonical").map((l) => l.href ?? ""),
    jsonLd,
  };
}

function paginaDaLoja(perfil: BarberCatalogProfile, nome = "loja"): PaginaLida {
  return {
    nome,
    path: `/${perfil.slug}`,
    canonical: `/${perfil.slug}`,
    exigeIndex: perfil.seo_indexable,
    cabeca: juntar(
      cabecaDaRaiz(),
      cabecaDe(LojaRoute, {
        loaderData: { ...perfil, vitrine: null },
        params: { slug: perfil.slug },
      }),
    ),
  };
}

function paginas(): PaginaLida[] {
  const raiz = cabecaDaRaiz();
  const fixa = (nome: string, path: string, rota: { options: { head?: unknown } }) => ({
    nome,
    path,
    canonical: path,
    exigeIndex: true,
    cabeca: juntar(raiz, cabecaDe(rota)),
  });
  return [
    fixa("home", "/", HomeRoute),
    fixa("planos", "/planos", PlanosRoute),
    fixa("funcionalidades", "/funcionalidades", FuncionalidadesRoute),
    fixa("blog", "/blog", BlogRoute),
    fixa("contato", "/contato", ContatoRoute),
    paginaDoPost(POST),
    paginaDaLoja(LOJA),
    {
      nome: "agendar",
      path: `/agendar/${LOJA.slug}`,
      canonical: `/${LOJA.slug}`,
      foraDoSitemap: true,
      exigeIndex: false,
      cabeca: juntar(
        raiz,
        cabecaDe(AgendarRoute, {
          loaderData: { nome: LOJA.name },
          params: { shopSlug: LOJA.slug },
        }),
      ),
    },
  ];
}

const pagina = (nome: string) => paginas().find((p) => p.nome === nome)!;

/** No unit os arquivos do site são os de public/. */
function semProblemas(r: Resultado): void {
  const faltando = r.arquivos
    .filter((a) => !existsSync(`public${a}`))
    .map((a) => `${a} não existe`);
  expect([...r.problemas, ...faltando]).toEqual([]);
}

function jsonLdValido(p: PaginaLida): Objeto[] {
  const r = conferirJsonLd(p, CTX);
  semProblemas(r);
  return r.blocos;
}

// ---------------------------------------------------------------- testes

describe("JSON-LD das páginas públicas", () => {
  it("home: SoftwareApplication, Organization, WebSite e FAQPage válidos", () => {
    const tipos = jsonLdValido(pagina("home")).map((b) => tiposDe(b)[0]);
    expect(tipos.sort()).toEqual(["FAQPage", "Organization", "SoftwareApplication", "WebSite"]);
  });

  it("planos: BreadcrumbList termina na própria página (canonical)", () => {
    const blocos = jsonLdValido(pagina("planos"));
    const trilha = blocos.find((b) => tiposDe(b)[0] === "BreadcrumbList")!;
    const itens = trilha["itemListElement"] as Objeto[];
    expect(itens[0]?.["item"]).toBe(`${ORIGEM}/`);
    expect(itens.at(-1)?.["item"]).toBe(`${ORIGEM}/planos`);
    expect(blocos.map((b) => tiposDe(b)[0]).sort()).toEqual([
      "BreadcrumbList",
      "Organization",
      "SoftwareApplication",
    ]);
  });

  it("funcionalidades e /agendar: JSON-LD, se houver, passa pelas mesmas regras", () => {
    for (const nome of ["funcionalidades", "agendar"]) jsonLdValido(pagina(nome));
  });

  it("funcionalidades e contato: BreadcrumbList da raiz até a própria página", () => {
    for (const [nome, caminho] of [
      ["funcionalidades", "/funcionalidades"],
      ["contato", "/contato"],
    ] as const) {
      const blocos = jsonLdValido(pagina(nome));
      expect(blocos.map((b) => tiposDe(b)[0])).toEqual(["BreadcrumbList"]);
      const itens = blocos[0]!["itemListElement"] as Objeto[];
      expect(itens[0]?.["item"]).toBe(`${ORIGEM}/`);
      expect(itens.at(-1)?.["item"]).toBe(`${ORIGEM}${caminho}`);
    }
  });

  it("blog: Blog com publisher e logo que existe", () => {
    const blocos = jsonLdValido(pagina("blog"));
    expect(blocos.map((b) => tiposDe(b)[0])).toEqual(["Blog"]);
    expect(blocos[0]).toMatchObject({ url: `${ORIGEM}/blog` });
  });

  it("post: BlogPosting com datas ISO, autor e publisher, e a trilha até o post", () => {
    const blocos = jsonLdValido(pagina("post"));
    expect(blocos.map((b) => tiposDe(b)[0])).toEqual(["BlogPosting", "BreadcrumbList"]);
    expect(blocos[0]).toMatchObject({
      headline: POST.title,
      url: `${ORIGEM}/blog/${POST.slug}`,
      mainEntityOfPage: `${ORIGEM}/blog/${POST.slug}`,
      datePublished: POST.published_at,
      dateModified: POST.updated_at,
      author: { "@type": "Person", name: POST.author_name },
    });
    const itens = blocos[1]!["itemListElement"] as Objeto[];
    expect(itens.at(-1)?.["item"]).toBe(`${ORIGEM}/blog/${POST.slug}`);
  });

  it("post sem data de publicação nem autor: nenhum campo nulo, a regra acusa a data que falta", () => {
    const semData = paginaDoPost(
      { ...POST, published_at: null, updated_at: null, author_name: null },
      "post sem data",
    );
    const r = conferirJsonLd(semData, CTX);
    const [post] = r.blocos;
    expect(JSON.stringify(post)).not.toContain("null");
    expect(post).not.toHaveProperty("datePublished");
    expect(post).toMatchObject({ author: { "@type": "Organization" } });
    // sem data o BlogPosting fica incompleto: o validador diz, não esconde
    expect(r.problemas.join("\n")).toMatch(/datePublished: devia ser data ISO/);
  });

  it("empresa: tipo do ramo, endereço, serviços com preço e agendamento vêm do cadastro", () => {
    const [empresa, ...resto] = jsonLdValido(pagina("loja"));
    expect(resto).toEqual([]);
    expect(tiposDe(empresa!)).toEqual(["HairSalon", "NailSalon"]);
    expect(empresa).toMatchObject({
      name: LOJA.name,
      description: LOJA.description,
      telephone: LOJA.phone,
      url: `${ORIGEM}/${LOJA.slug}`,
      address: {
        streetAddress: LOJA.address,
        addressLocality: LOJA.city,
        addressRegion: LOJA.state,
      },
    });
    const ofertas = (empresa!["hasOfferCatalog"] as Objeto)["itemListElement"] as Objeto[];
    expect(ofertas.map((o) => (o["itemOffered"] as Objeto)["name"])).toEqual(
      LOJA.services.map((s) => s.nome),
    );
    // serviço sem preço no cadastro não ganha preço inventado
    expect(ofertas[2]).not.toHaveProperty("price");
    expect(ofertas[0]).toMatchObject({ price: "50.00", priceCurrency: "BRL" });
  });

  it("empresa com cadastro mínimo: nada inventado nem campo vazio", () => {
    const minima: BarberCatalogProfile = {
      ...LOJA,
      description: null,
      phone: null,
      address: null,
      neighborhood: null,
      services: [],
      opening_hours: {},
      image_path: null,
      image_url: null,
      booking_enabled: false,
      payment_methods: null,
      ramos: [],
      latitude: null,
      longitude: null,
      instagram_url: null,
    };
    const [empresa] = jsonLdValido(paginaDaLoja(minima, "loja mínima"));
    expect(tiposDe(empresa!)).toEqual(["LocalBusiness"]);
    for (const campo of [
      "description",
      "telephone",
      "image",
      "geo",
      "openingHoursSpecification",
      "priceRange",
      "paymentAccepted",
      "sameAs",
      "hasOfferCatalog",
      "potentialAction",
    ]) {
      expect(empresa, `campo inventado: ${campo}`).not.toHaveProperty(campo);
    }
  });

  it("empresa não publicada não publica JSON-LD", () => {
    const cabeca = cabecaDe(LojaRoute, {
      loaderData: { ...LOJA, published: false, vitrine: null },
      params: { slug: LOJA.slug },
    });
    expect(cabeca.scripts ?? []).toEqual([]);
  });
});

describe("metadados das páginas públicas", () => {
  it("title e description presentes e únicos por página", () => {
    const tituloDaRaiz = cabecaDaRaiz().meta?.find((m) => m?.title)?.title;
    expect(conferirUnicidade(paginas(), tituloDaRaiz)).toEqual([]);
  });

  it("canonical, og:url, og:title, twitter:*, og:description e og:image", () => {
    for (const p of paginas()) semProblemas(conferirMetadados(p, CTX));
  });

  it("robots da página coerente com robots.txt e sitemap", () => {
    for (const p of paginas()) {
      // páginas fixas: a lista do sitemap; empresa e post entram pelo banco
      const noSitemap = p.nome === "loja" || p.nome === "post" ? undefined : NO_SITEMAP.has(p.path);
      expect(conferirIndexacao(p, ROBOTS, noSitemap)).toEqual([]);
    }
  });

  it("empresa não indexável: noindex", () => {
    // O outro lado (o sitemap não lista loja não indexável) é provado no banco,
    // executando a função: tests/sql/marketplace-sitemap-num-retrato.sql
    // ("perfil não indexável não pode ir ao sitemap"), no test-db-local do CI.
    const p = paginaDaLoja({ ...LOJA, seo_indexable: false });
    expect(p.cabeca.meta.get("robots")).toMatch(/noindex/);
    expect(conferirIndexacao(p, ROBOTS, false)).toEqual([]);
  });

  it("leitor do robots.txt: prefixo, * e $ como na RFC 9309", () => {
    expect(casaRegra("/app", "/app/agenda")).toBe(true);
    // prefixo puro, como na RFC: "/app" também pega "/apps"
    expect(casaRegra("/app", "/apps")).toBe(true);
    expect(casaRegra("/app", "/ajuda")).toBe(false);
    expect(casaRegra("/api/*/x", "/api/public/x")).toBe(true);
    expect(casaRegra("/*.pdf$", "/docs/a.pdf")).toBe(true);
    expect(casaRegra("/*.pdf$", "/docs/a.pdf?v=1")).toBe(false);
    expect(robotsPermite(ROBOTS, "/api/public/loja-imagem/x")).toBe(true);
    expect(robotsPermite(ROBOTS, "/api/public/blog/x")).toBe(false);
  });

  it("toda página fixa do sitemap é liberada no robots.txt, que aponta o sitemap", () => {
    for (const { path } of PAGINAS_FIXAS_DO_SITEMAP) {
      expect(robotsPermite(ROBOTS, path), `${path} no sitemap mas bloqueada`).toBe(true);
    }
    expect(ROBOTS).toMatch(new RegExp(`^Sitemap: ${ORIGEM}/sitemap\\.xml$`, "m"));
  });

  it("as regras acusam o que deviam (sem falso verde)", () => {
    // um caso por família de regra, direto no módulo comum
    const base = pagina("planos");
    const quebrada: PaginaLida = {
      ...base,
      cabeca: {
        ...base.cabeca,
        titulo: "Outro",
        canonicos: [],
        meta: new Map([...base.cabeca.meta, ["og:image", "https://cdn.externo.com.br/x.png"]]),
        jsonLd: ['{"@context":"https://schema.org","@type":"Product","name":"x"}', "{", "<b>"],
      },
    };
    const meta = conferirMetadados(quebrada, CTX).problemas.join("\n");
    expect(meta).toMatch(/0 canonical/);
    expect(meta).toMatch(/og:title diferente/);
    expect(meta).toMatch(/og:image fora do domínio/);
    const ld = conferirJsonLd(quebrada, CTX).problemas.join("\n");
    expect(ld).toMatch(/sem regra: Product/);
    expect(ld).toMatch(/JSON inválido/);
    expect(ld).toMatch(/"<" cru/);
    expect(conferirIndexacao({ ...base, path: "/app" }, ROBOTS, true).join()).toMatch(/bloqueada/);
    // og:image malformada vira problema, nunca exceção
    const torta = { ...base, cabeca: { ...base.cabeca, meta: new Map([["og:image", "/x.png"]]) } };
    expect(() => conferirIndexacao(torta, ROBOTS, true)).not.toThrow();
    expect(conferirMetadados(torta, CTX).problemas.join()).toMatch(/URL inválida/);
  });
});

describe("llms.txt coerente com as rotas", () => {
  const LLMS = readFileSync("public/llms.txt", "utf8");
  const ROTAS = readdirSync("src/routes", { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => f.replaceAll("\\", "/"));

  /**
   * O arquivo de rota que atende o caminho (TanStack: "." separa segmentos, $ é
   * parâmetro). Sem `modelo`, a rota precisa de ao menos um segmento literal: o
   * $slug.tsx (página da empresa) casaria qualquer link de um segmento e
   * esconderia um erro de digitação em /planos ou /contato.
   */
  function rotaDe(caminho: string, modelo = false): string | undefined {
    const segs = caminho.replace(/^\//, "").replace(/\/$/, "").split("/").filter(Boolean);
    if (segs.length === 0) return ROTAS.find((r) => r === "index.tsx");
    // arquivo pedido literalmente (llms-full.txt, sitemap.xml, rss.xml…): "[.]" escapa o ponto
    return ROTAS.find((r) => {
      const nome = r
        .replace(/\.(tsx|ts)$/, "")
        .replace(/\.index$/, "")
        .replace(/\[\.\]/g, "\u0000")
        .split(/[./]/)
        .map((p) => p.replaceAll("\u0000", "."))
        .filter((p) => p !== "index" && !p.startsWith("_"));
      if (nome.length !== segs.length) return false;
      if (!modelo && nome.every((p) => p.startsWith("$"))) return false;
      return nome.every((p, i) => p.startsWith("$") || p === segs[i]);
    });
  }

  it("todo link do llms.txt para o site casa com uma rota que existe", () => {
    // o caminho vai até espaço, ")" ou crase, aceitando modelos <uf>; pontuação final não conta
    const links = [...LLMS.matchAll(/https:\/\/brizu\.com\.br(\/(?:[^\s)`<>]|<[^>\s]+>)*)?/g)].map(
      (m) => (m[1] ?? "/").replace(/[.,;:]+$/, "") || "/",
    );
    expect(links.length).toBeGreaterThan(10);
    // modelos com <nome-da-empresa>, <uf>, <cidade> viram parâmetro
    const semRota = links.filter((l) => !rotaDe(l.replace(/<[^>]+>/g, "x"), /</.test(l)));
    expect(semRota).toEqual([]);
  });

  it("os caminhos citados em exemplo também existem", () => {
    const exemplos = [...LLMS.matchAll(/`(\/[a-z0-9/_-]+)`/g)].map((m) => m[1]!);
    expect(exemplos.length).toBeGreaterThan(0);
    expect(exemplos.filter((e) => !rotaDe(e))).toEqual([]);
  });

  it("as páginas fixas do sitemap que o visitante procura estão no llms.txt", () => {
    for (const { path } of PAGINAS_FIXAS_DO_SITEMAP) {
      if (path === "/") continue;
      expect(LLMS, `${path} fora do llms.txt`).toContain(`https://brizu.com.br${path}`);
    }
  });

  it("o leitor de rotas acusa caminho inexistente (sem falso verde)", () => {
    expect(rotaDe("/planos")).toBe("planos.tsx");
    expect(rotaDe("/buscar/sp/sao-paulo")).toBeTruthy();
    expect(rotaDe("/llms-full.txt")).toBeTruthy();
    expect(rotaDe("/rota-que-nao-existe/x/y")).toBeUndefined();
    // um segmento só não cai na página da empresa por acaso
    expect(rotaDe("/plano")).toBeUndefined();
    expect(rotaDe("/x", true)).toBe("$slug.tsx");
  });
});
