/**
 * D7 (encontrabilidade): validação automática do JSON-LD e dos metadados das
 * páginas públicas — home, planos, funcionalidades, página da empresa e fluxo
 * /agendar.
 *
 * Lê o `head()` de cada rota (é ele que vira o `<head>` do SSR) e junta com o
 * `head()` da raiz pela mesma regra do TanStack Router (headContentUtils: o
 * título e cada `name`/`property` da rota mais funda valem; os `link` se
 * somam). Assim confere o que o buscador recebe de fato, sem subir servidor.
 *
 * Confere o contrato schema.org e o que o Google pede de cada campo usado; NÃO
 * promete elegibilidade a resultado avançado que depende de dado que o Brizu não
 * tem (nota de software, por exemplo).
 *
 * Um tipo schema.org novo numa dessas páginas faz o teste falhar de propósito:
 * quem o adicionar escreve aqui os campos obrigatórios dele.
 */
import { existsSync, readFileSync } from "node:fs";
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

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

type Objeto = Record<string, unknown>;
type Meta = Record<string, string>;
type Cabeca = {
  meta?: Array<Meta | undefined>;
  links?: Array<Record<string, string> | undefined>;
  scripts?: Array<{ type?: string; children?: string } | undefined>;
};

const ORIGEM = MARCA.origem;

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
function juntar(...cabecas: Cabeca[]) {
  const metas = cabecas.map((c) => c.meta ?? []);
  let titulo: string | undefined;
  const porAtributo = new Map<string, string>();
  for (let i = metas.length - 1; i >= 0; i--) {
    const lista = metas[i];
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
  const scripts = cabecas
    .flatMap((c) => c.scripts ?? [])
    .filter((s): s is { type?: string; children?: string } => !!s);
  return { titulo, meta: porAtributo, links, scripts };
}

type Pagina = {
  nome: string;
  path: string;
  /** canonical esperado (caminho); o fluxo /agendar aponta para a empresa. */
  canonical: string;
  cabeca: ReturnType<typeof juntar>;
  /** Fica fora do sitemap de propósito (canonical em outra página). */
  foraDoSitemap?: boolean;
};

function paginas(): Pagina[] {
  const raiz = cabecaDaRaiz();
  return [
    { nome: "home", path: "/", canonical: "/", cabeca: juntar(raiz, cabecaDe(HomeRoute)) },
    {
      nome: "planos",
      path: "/planos",
      canonical: "/planos",
      cabeca: juntar(raiz, cabecaDe(PlanosRoute)),
    },
    {
      nome: "funcionalidades",
      path: "/funcionalidades",
      canonical: "/funcionalidades",
      cabeca: juntar(raiz, cabecaDe(FuncionalidadesRoute)),
    },
    {
      nome: "loja",
      path: `/${LOJA.slug}`,
      canonical: `/${LOJA.slug}`,
      cabeca: juntar(
        raiz,
        cabecaDe(LojaRoute, {
          loaderData: { ...LOJA, vitrine: null },
          params: { slug: LOJA.slug },
        }),
      ),
    },
    {
      nome: "agendar",
      path: `/agendar/${LOJA.slug}`,
      canonical: `/${LOJA.slug}`,
      foraDoSitemap: true,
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

// ---------------------------------------------------------------- JSON-LD

function jsonLdDe(pagina: Pagina): Objeto[] {
  return pagina.cabeca.scripts
    .filter((s) => s.type === "application/ld+json")
    .map((s) => {
      expect(typeof s.children, `${pagina.nome}: JSON-LD sem conteúdo`).toBe("string");
      // `</script>` vindo de cadastro não pode fechar a tag (jsonLdSeguro escapa)
      expect(s.children, `${pagina.nome}: "<" cru dentro do JSON-LD`).not.toMatch(/</);
      return JSON.parse(s.children as string) as Objeto;
    });
}

const TIPOS_DE_EMPRESA = new Set([
  "LocalBusiness",
  "HairSalon",
  "BarberShop",
  "NailSalon",
  "BeautySalon",
  "TattooParlor",
  "HealthAndBeautyBusiness",
  "DaySpa",
  "ExerciseGym",
  "SportsActivityLocation",
  "EducationalOrganization",
]);

/** Texto de exemplo esquecido no código (nunca vem de cadastro real). */
const FICTICIO = /lorem ipsum|example\.(com|org|net)|fulano|placeholder|\bTODO\b|\bFIXME\b|xxx/i;

function tiposDe(no: Objeto): string[] {
  const t = no["@type"];
  return Array.isArray(t) ? (t as string[]) : typeof t === "string" ? [t] : [];
}

function texto(no: Objeto, campo: string, onde: string): string {
  const v = no[campo];
  expect(typeof v, `${onde}: "${campo}" ausente`).toBe("string");
  expect((v as string).trim(), `${onde}: "${campo}" vazio`).not.toBe("");
  return v as string;
}

function urlAbsoluta(valor: unknown, onde: string, { doSite = false } = {}): string {
  expect(typeof valor, `${onde}: URL ausente`).toBe("string");
  const url = new URL(valor as string);
  expect(url.protocol, `${onde}: URL não é https`).toBe("https:");
  if (doSite) expect(url.origin, `${onde}: URL fora do domínio canônico`).toBe(ORIGEM);
  return valor as string;
}

function objeto(valor: unknown, onde: string): Objeto {
  expect(valor && typeof valor === "object" && !Array.isArray(valor), `${onde}: objeto`).toBe(true);
  return valor as Objeto;
}

function lista(valor: unknown, onde: string): unknown[] {
  expect(Array.isArray(valor), `${onde}: lista`).toBe(true);
  expect((valor as unknown[]).length, `${onde}: lista vazia`).toBeGreaterThan(0);
  return valor as unknown[];
}

/** Nada nulo, vazio ou de exemplo em lugar nenhum da árvore. */
function semVazioNemFicticio(valor: unknown, onde: string): void {
  expect(valor, `${onde}: nulo`).not.toBeNull();
  expect(valor, `${onde}: indefinido`).not.toBeUndefined();
  if (typeof valor === "string") {
    expect(valor.trim(), `${onde}: texto vazio`).not.toBe("");
    expect(valor, `${onde}: texto de exemplo`).not.toMatch(FICTICIO);
  } else if (typeof valor === "number") {
    expect(Number.isFinite(valor), `${onde}: número inválido`).toBe(true);
  } else if (Array.isArray(valor)) {
    expect(valor.length, `${onde}: lista vazia`).toBeGreaterThan(0);
    valor.forEach((v, i) => semVazioNemFicticio(v, `${onde}[${i}]`));
  } else if (valor && typeof valor === "object") {
    const chaves = Object.keys(valor);
    expect(chaves.length, `${onde}: objeto vazio`).toBeGreaterThan(0);
    for (const k of chaves) semVazioNemFicticio((valor as Objeto)[k], `${onde}.${k}`);
  }
}

function conferirOferta(oferta: Objeto, onde: string) {
  expect(tiposDe(oferta), onde).toEqual(["Offer"]);
  const item = objeto(oferta["itemOffered"], `${onde}.itemOffered`);
  conferirNo(item, `${onde}.itemOffered`);
  if ("price" in oferta) {
    expect(String(oferta["price"]), `${onde}: preço`).toMatch(/^\d+(\.\d{2})?$/);
    expect(Number(oferta["price"]), `${onde}: preço positivo`).toBeGreaterThan(0);
    expect(oferta["priceCurrency"], `${onde}: moeda`).toBe("BRL");
  }
}

/** Campos obrigatórios por tipo (schema.org e resultados avançados do Google). */
function conferirNo(no: Objeto, onde: string): void {
  const tipos = tiposDe(no);
  expect(tipos.length, `${onde}: sem @type`).toBeGreaterThan(0);

  if (tipos.every((t) => TIPOS_DE_EMPRESA.has(t))) {
    texto(no, "name", onde);
    urlAbsoluta(no["url"], `${onde}.url`, { doSite: true });
    const endereco = objeto(no["address"], `${onde}.address`);
    expect(tiposDe(endereco), `${onde}.address`).toEqual(["PostalAddress"]);
    expect(endereco["addressCountry"], `${onde}.address.addressCountry`).toBe("BR");
    if ("image" in no) urlAbsoluta(no["image"], `${onde}.image`);
    if ("hasOfferCatalog" in no) {
      const catalogo = objeto(no["hasOfferCatalog"], `${onde}.hasOfferCatalog`);
      expect(tiposDe(catalogo), onde).toEqual(["OfferCatalog"]);
      lista(catalogo["itemListElement"], `${onde}.hasOfferCatalog.itemListElement`).forEach(
        (o, i) => conferirOferta(objeto(o, onde), `${onde}.hasOfferCatalog[${i}]`),
      );
    }
    if ("potentialAction" in no) {
      const acao = objeto(no["potentialAction"], `${onde}.potentialAction`);
      expect(tiposDe(acao), onde).toEqual(["ReserveAction"]);
      const alvo = objeto(acao["target"], `${onde}.potentialAction.target`);
      urlAbsoluta(alvo["urlTemplate"], `${onde}.potentialAction.target.urlTemplate`, {
        doSite: true,
      });
    }
    // nota sem avaliação real seria dado falso (o perfil não traz avaliações)
    expect(no, `${onde}: aggregateRating inventado`).not.toHaveProperty("aggregateRating");
    expect(no, `${onde}: review inventado`).not.toHaveProperty("review");
    return;
  }

  expect(tipos.length, `${onde}: vários @type fora de empresa`).toBe(1);
  const [tipo] = tipos;
  switch (tipo) {
    case "Organization": {
      texto(no, "name", onde);
      urlAbsoluta(no["url"], `${onde}.url`, { doSite: true });
      const logo = objeto(no["logo"], `${onde}.logo`);
      const urlDoLogo = urlAbsoluta(logo["url"], `${onde}.logo.url`, { doSite: true });
      expect(existsSync(`public${new URL(urlDoLogo).pathname}`), `${onde}: logo não existe`).toBe(
        true,
      );
      break;
    }
    case "SoftwareApplication": {
      texto(no, "name", onde);
      texto(no, "applicationCategory", onde);
      texto(no, "operatingSystem", onde);
      urlAbsoluta(no["url"], `${onde}.url`, { doSite: true });
      // Contrato schema.org, NÃO elegibilidade ao resultado avançado do Google:
      // o Google exige offers E nota/review para "Software App", e o Brizu não
      // tem avaliações reais de clientes. Sem fonte de nota verdadeira, a regra é
      // não publicar nota nenhuma (inventar seria dado falso em rich snippet).
      expect(no, `${onde}: aggregateRating sem fonte real`).not.toHaveProperty("aggregateRating");
      expect(no, `${onde}: review sem fonte real`).not.toHaveProperty("review");
      const ofertas = objeto(no["offers"], `${onde}.offers`);
      const [tipoDaOferta, ...outros] = tiposDe(ofertas);
      expect(outros, `${onde}.offers: um só @type`).toEqual([]);
      expect(["Offer", "AggregateOffer"], `${onde}.offers: @type`).toContain(tipoDaOferta);
      expect(ofertas["priceCurrency"], `${onde}.offers.priceCurrency`).toBe("BRL");
      if (tipoDaOferta === "AggregateOffer") {
        const menor = Number(ofertas["lowPrice"]);
        expect(menor, `${onde}.offers.lowPrice`).toBeGreaterThan(0);
        expect(Number(ofertas["highPrice"]), `${onde}.offers.highPrice`).toBeGreaterThanOrEqual(
          menor,
        );
        // o AggregateOffer resume os planos: a lista é obrigatória e bate com o catálogo
        {
          const planos = lista(ofertas["offers"], `${onde}.offers.offers`);
          expect(ofertas["offerCount"], `${onde}.offers.offerCount`).toBe(planos.length);
          const precos = planos.map((o, i) => {
            const plano = objeto(o, `${onde}.offers.offers[${i}]`);
            expect(tiposDe(plano), `${onde}.offers.offers[${i}]`).toEqual(["Offer"]);
            expect(plano["priceCurrency"], `${onde}.offers.offers[${i}]`).toBe("BRL");
            urlAbsoluta(plano["url"], `${onde}.offers.offers[${i}].url`, { doSite: true });
            return Number(plano["price"]);
          });
          // a faixa agregada é a dos planos que ela resume
          expect(Math.min(...precos), `${onde}.offers.lowPrice`).toBe(menor);
          expect(Math.max(...precos), `${onde}.offers.highPrice`).toBe(
            Number(ofertas["highPrice"]),
          );
          expect(precos, `${onde}.offers.offers: preços do catálogo de planos`).toEqual(
            PLAN_TIERS.map((t) => STRIPE_CATALOG[t].prices.monthly.amountCents / 100),
          );
        }
      } else {
        expect(Number(ofertas["price"]), `${onde}.offers.price`).toBeGreaterThan(0);
      }
      break;
    }
    case "WebSite": {
      texto(no, "name", onde);
      urlAbsoluta(no["url"], `${onde}.url`, { doSite: true });
      if ("potentialAction" in no) {
        const busca = objeto(no["potentialAction"], `${onde}.potentialAction`);
        expect(tiposDe(busca), onde).toEqual(["SearchAction"]);
        const alvo = urlAbsoluta(busca["target"], `${onde}.potentialAction.target`, {
          doSite: true,
        });
        expect(alvo, `${onde}: alvo da busca sem o termo`).toContain("{search_term_string}");
        expect(busca["query-input"], onde).toBe("required name=search_term_string");
      }
      break;
    }
    case "FAQPage": {
      lista(no["mainEntity"], `${onde}.mainEntity`).forEach((q, i) => {
        const pergunta = objeto(q, `${onde}.mainEntity[${i}]`);
        expect(tiposDe(pergunta), onde).toEqual(["Question"]);
        texto(pergunta, "name", `${onde}.mainEntity[${i}]`);
        const resposta = objeto(pergunta["acceptedAnswer"], `${onde}.mainEntity[${i}]`);
        expect(tiposDe(resposta), onde).toEqual(["Answer"]);
        texto(resposta, "text", `${onde}.mainEntity[${i}].acceptedAnswer`);
      });
      break;
    }
    case "BreadcrumbList": {
      lista(no["itemListElement"], `${onde}.itemListElement`).forEach((e, i) => {
        const item = objeto(e, `${onde}.itemListElement[${i}]`);
        expect(tiposDe(item), onde).toEqual(["ListItem"]);
        expect(item["position"], `${onde}: posições 1..n em ordem`).toBe(i + 1);
        texto(item, "name", `${onde}.itemListElement[${i}]`);
        urlAbsoluta(item["item"], `${onde}.itemListElement[${i}].item`, { doSite: true });
      });
      break;
    }
    case "Service":
      texto(no, "name", onde);
      break;
    default:
      throw new Error(`${onde}: tipo schema.org sem regra neste teste: ${tipo}`);
  }
}

function conferirJsonLd(pagina: Pagina): Objeto[] {
  const blocos = jsonLdDe(pagina);
  blocos.forEach((bloco, i) => {
    const onde = `${pagina.nome}: JSON-LD #${i + 1}`;
    expect(bloco["@context"], `${onde}: @context`).toBe("https://schema.org");
    semVazioNemFicticio(bloco, onde);
    conferirNo(bloco, onde);
  });
  // "@id" repetido na mesma página funde nós diferentes num só
  const ids = blocos.map((b) => b["@id"]).filter(Boolean);
  expect(new Set(ids).size, `${pagina.nome}: @id repetido`).toBe(ids.length);
  return blocos;
}

// ---------------------------------------------------------------- robots.txt

const ROBOTS = readFileSync("public/robots.txt", "utf8");

/** Regras do grupo `User-agent: *` (o mesmo grupo de todos os robôs listados). */
function regrasDoRobots() {
  const regras: Array<{ permitir: boolean; caminho: string }> = [];
  for (const linha of ROBOTS.split(/\r?\n/)) {
    const m = /^(Allow|Disallow):\s*(\S*)/i.exec(linha.trim());
    if (m && m[2]) regras.push({ permitir: m[1].toLowerCase() === "allow", caminho: m[2] });
  }
  return regras;
}

/** Caminho de regra do robots.txt casa com o início do caminho; `*` e `$` (RFC 9309). */
function casaRegra(regra: string, caminho: string): boolean {
  const ancorada = regra.endsWith("$");
  const corpo = (ancorada ? regra.slice(0, -1) : regra)
    .split("*")
    .map((parte) => parte.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${corpo}${ancorada ? "$" : ""}`).test(caminho);
}

/** Regra mais longa que casa vence; empate fica com Allow (RFC 9309). */
function robotsPermite(caminho: string): boolean {
  let melhor: { permitir: boolean; caminho: string } | undefined;
  for (const r of regrasDoRobots()) {
    if (!casaRegra(r.caminho, caminho)) continue;
    if (
      !melhor ||
      r.caminho.length > melhor.caminho.length ||
      (r.caminho.length === melhor.caminho.length && r.permitir)
    ) {
      melhor = r;
    }
  }
  return melhor?.permitir ?? true;
}

// ---------------------------------------------------------------- testes

describe("JSON-LD das páginas públicas", () => {
  it("home: SoftwareApplication, Organization, WebSite e FAQPage válidos", () => {
    const home = paginas().find((p) => p.nome === "home")!;
    const tipos = conferirJsonLd(home).map((b) => tiposDe(b)[0]);
    expect(tipos.sort()).toEqual(["FAQPage", "Organization", "SoftwareApplication", "WebSite"]);
  });

  it("planos: BreadcrumbList termina na própria página (canonical)", () => {
    const planos = paginas().find((p) => p.nome === "planos")!;
    const blocos = conferirJsonLd(planos);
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
    for (const nome of ["funcionalidades", "agendar"]) {
      conferirJsonLd(paginas().find((p) => p.nome === nome)!);
    }
  });

  it("empresa: tipo do ramo, endereço, serviços com preço e agendamento vêm do cadastro", () => {
    const loja = paginas().find((p) => p.nome === "loja")!;
    const [empresa, ...resto] = conferirJsonLd(loja);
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
    const raiz = cabecaDaRaiz();
    const pagina: Pagina = {
      nome: "loja mínima",
      path: `/${LOJA.slug}`,
      canonical: `/${LOJA.slug}`,
      cabeca: juntar(
        raiz,
        cabecaDe(LojaRoute, {
          loaderData: { ...minima, vitrine: null },
          params: { slug: LOJA.slug },
        }),
      ),
    };
    const [empresa] = conferirJsonLd(pagina);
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
    const todas = paginas();
    for (const p of todas) {
      expect(p.cabeca.titulo?.trim(), `${p.nome}: sem title`).toBeTruthy();
      expect(p.cabeca.meta.get("description")?.trim(), `${p.nome}: sem description`).toBeTruthy();
      expect(p.cabeca.titulo, `${p.nome}: title genérico da raiz`).not.toBe(
        cabecaDaRaiz().meta?.find((m) => m?.title)?.title,
      );
    }
    const titulos = todas.map((p) => p.cabeca.titulo);
    const descricoes = todas.map((p) => p.cabeca.meta.get("description"));
    expect(new Set(titulos).size, `title repetido: ${titulos.join(" | ")}`).toBe(todas.length);
    expect(new Set(descricoes).size, "description repetida").toBe(todas.length);
  });

  it("um único canonical, absoluto, no domínio canônico", () => {
    for (const p of paginas()) {
      const canonicos = p.cabeca.links.filter((l) => l.rel === "canonical");
      expect(canonicos, `${p.nome}: canonical`).toHaveLength(1);
      expect(canonicos[0]?.href, `${p.nome}: canonical`).toBe(`${ORIGEM}${p.canonical}`);
      expect(p.cabeca.meta.get("og:url"), `${p.nome}: og:url`).toBe(`${ORIGEM}${p.path}`);
    }
  });

  it("og:title e twitter:title iguais ao title", () => {
    for (const p of paginas()) {
      expect(p.cabeca.meta.get("og:title"), `${p.nome}: og:title`).toBe(p.cabeca.titulo);
      expect(p.cabeca.meta.get("twitter:title"), `${p.nome}: twitter:title`).toBe(p.cabeca.titulo);
      expect(p.cabeca.meta.get("og:description"), `${p.nome}: og:description`).toBe(
        p.cabeca.meta.get("description"),
      );
    }
  });

  it("og:image absoluta e o arquivo existe (ou é a foto permanente liberada no robots)", () => {
    for (const p of paginas()) {
      const imagem = urlAbsoluta(p.cabeca.meta.get("og:image"), `${p.nome}: og:image`);
      expect(p.cabeca.meta.get("twitter:image"), `${p.nome}: twitter:image`).toBe(imagem);
      // prévia de compartilhamento só com imagem nossa: arquivo de public/ ou a
      // foto permanente da empresa (link externo vence ou some)
      const url = new URL(imagem);
      expect(url.origin, `${p.nome}: og:image fora do domínio`).toBe(ORIGEM);
      if (url.pathname.startsWith("/api/public/loja-imagem/")) {
        expect(robotsPermite(url.pathname), `${p.nome}: foto bloqueada no robots`).toBe(true);
        continue;
      }
      expect(existsSync(`public${url.pathname}`), `${p.nome}: ${url.pathname} não existe`).toBe(
        true,
      );
    }
  });

  it("robots da página coerente com robots.txt e sitemap", () => {
    const noSitemap = new Set(PAGINAS_FIXAS_DO_SITEMAP.map((e) => e.path));
    for (const p of paginas()) {
      const robots = p.cabeca.meta.get("robots") ?? "";
      const indexavel = !/noindex/.test(robots);
      // bloqueada no robots.txt, o buscador nem lê o noindex/canonical da página
      expect(robotsPermite(p.path), `${p.nome}: bloqueada no robots.txt`).toBe(true);
      if (p.foraDoSitemap) {
        expect(noSitemap.has(p.path), `${p.nome}: não deve estar no sitemap`).toBe(false);
        continue;
      }
      expect(indexavel, `${p.nome}: robots "${robots}"`).toBe(true);
      // páginas fixas: no sitemap; a da empresa entra pelo banco (seo_indexable)
      if (p.nome !== "loja") expect(noSitemap.has(p.path), `${p.nome}: fora do sitemap`).toBe(true);
    }
  });

  it("empresa não indexável: noindex", () => {
    const cabeca = juntar(
      cabecaDaRaiz(),
      cabecaDe(LojaRoute, {
        loaderData: { ...LOJA, seo_indexable: false, vitrine: null },
        params: { slug: LOJA.slug },
      }),
    );
    // O outro lado (o sitemap não lista loja não indexável) é provado no banco,
    // executando a função: tests/sql/marketplace-sitemap-num-retrato.sql
    // ("perfil não indexável não pode ir ao sitemap"), no test-db-local do CI.
    expect(cabeca.meta.get("robots")).toMatch(/noindex/);
  });

  it("leitor do robots.txt: prefixo, * e $ como na RFC 9309", () => {
    expect(casaRegra("/app", "/app/agenda")).toBe(true);
    // prefixo puro, como na RFC: "/app" também pega "/apps"
    expect(casaRegra("/app", "/apps")).toBe(true);
    expect(casaRegra("/app", "/ajuda")).toBe(false);
    expect(casaRegra("/api/*/x", "/api/public/x")).toBe(true);
    expect(casaRegra("/*.pdf$", "/docs/a.pdf")).toBe(true);
    expect(casaRegra("/*.pdf$", "/docs/a.pdf?v=1")).toBe(false);
    expect(robotsPermite("/api/public/loja-imagem/x")).toBe(true);
    expect(robotsPermite("/api/public/blog/x")).toBe(false);
  });

  it("toda página fixa do sitemap é liberada no robots.txt, que aponta o sitemap", () => {
    for (const { path } of PAGINAS_FIXAS_DO_SITEMAP) {
      expect(robotsPermite(path), `${path} no sitemap mas bloqueada`).toBe(true);
    }
    expect(ROBOTS).toMatch(new RegExp(`^Sitemap: ${ORIGEM}/sitemap\\.xml$`, "m"));
  });
});
