/**
 * Regras de encontrabilidade (D7) das páginas públicas, comuns ao teste unit
 * (tests/unit/seo-paginas-publicas.test.ts, que lê o head() das rotas) e ao
 * e2e (tests/e2e/seo-head.spec.ts, que lê o HTML servido pelo build). Cada
 * função devolve a lista de problemas encontrados; os testes exigem lista vazia.
 * Sem dependência de vitest nem de Playwright, e sem "@/": roda nos dois.
 *
 * Confere o contrato schema.org e o que o Google pede de cada campo usado; NÃO
 * promete elegibilidade a resultado avançado que depende de dado que o Brizu não
 * tem (nota de software, por exemplo). Um tipo schema.org sem regra aqui vira
 * problema de propósito: quem o adicionar escreve os campos obrigatórios dele.
 */

export type Objeto = Record<string, unknown>;

export type ContextoSeo = {
  /** Domínio canônico (MARCA.origem). */
  origem: string;
  /** Preço mensal de cada plano, na ordem do catálogo (o AggregateOffer os resume). */
  precosDosPlanos: readonly number[];
};

/**
 * `problemas` vazio = tudo certo. `arquivos` são caminhos do site que a regra
 * não consegue conferir sozinha (logo, og:image): o unit procura em public/, o
 * e2e pede ao servidor.
 */
export type Resultado = { problemas: string[]; arquivos: string[] };

/** Cabeça lida de uma página: do head() juntado (unit) ou do HTML servido (e2e). */
export type CabecaLida = {
  titulo: string | undefined;
  /** name/property → content (um valor por atributo). */
  meta: Map<string, string>;
  /** href de cada <link rel="canonical">. */
  canonicos: string[];
  /** Texto cru de cada <script type="application/ld+json">. */
  jsonLd: unknown[];
};

export type PaginaLida = {
  nome: string;
  path: string;
  /** canonical esperado (caminho); o fluxo /agendar aponta para a empresa. */
  canonical: string;
  cabeca: CabecaLida;
  /** Fica fora do sitemap de propósito (canonical em outra página). */
  foraDoSitemap?: boolean;
  /**
   * `true`: a página tem de ser indexável (páginas fixas). `false`: pode ser
   * noindex (empresa com seo_indexable desligado), mas coerente com o sitemap.
   */
  exigeIndex: boolean;
};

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

/** Foto permanente da empresa: servida pela API, liberada no robots.txt. */
export const PREFIXO_FOTO_DA_LOJA = "/api/public/loja-imagem/";

export function tiposDe(no: Objeto): string[] {
  const t = no["@type"];
  return Array.isArray(t) ? (t as string[]) : typeof t === "string" ? [t] : [];
}

class Coletor {
  readonly problemas: string[] = [];
  readonly arquivos: string[] = [];
  constructor(private readonly ctx: ContextoSeo) {}

  erro(mensagem: string): void {
    this.problemas.push(mensagem);
  }

  texto(no: Objeto, campo: string, onde: string): void {
    const v = no[campo];
    if (typeof v !== "string") this.erro(`${onde}: "${campo}" ausente`);
    else if (v.trim() === "") this.erro(`${onde}: "${campo}" vazio`);
  }

  url(valor: unknown, onde: string, doSite = false): string | undefined {
    if (typeof valor !== "string") {
      this.erro(`${onde}: URL ausente`);
      return undefined;
    }
    let url: URL;
    try {
      url = new URL(valor);
    } catch {
      this.erro(`${onde}: URL inválida (${valor})`);
      return undefined;
    }
    if (url.protocol !== "https:") this.erro(`${onde}: URL não é https (${valor})`);
    if (doSite && url.origin !== this.ctx.origem)
      this.erro(`${onde}: URL fora do domínio canônico (${valor})`);
    return valor;
  }

  objeto(valor: unknown, onde: string): Objeto | undefined {
    if (valor && typeof valor === "object" && !Array.isArray(valor)) return valor as Objeto;
    this.erro(`${onde}: devia ser um objeto`);
    return undefined;
  }

  lista(valor: unknown, onde: string): unknown[] {
    if (!Array.isArray(valor)) {
      this.erro(`${onde}: devia ser uma lista`);
      return [];
    }
    if (valor.length === 0) this.erro(`${onde}: lista vazia`);
    return valor;
  }

  tipo(no: Objeto, esperado: string, onde: string): void {
    const tipos = tiposDe(no);
    if (tipos.length !== 1 || tipos[0] !== esperado)
      this.erro(`${onde}: @type devia ser ${esperado} (veio ${JSON.stringify(no["@type"])})`);
  }

  semInventar(no: Objeto, onde: string): void {
    for (const campo of ["aggregateRating", "review"])
      if (campo in no) this.erro(`${onde}: ${campo} sem fonte real (dado inventado)`);
  }
}

/** Nada nulo, vazio ou de exemplo em lugar nenhum da árvore. */
function semVazioNemFicticio(c: Coletor, valor: unknown, onde: string): void {
  if (valor === null) return c.erro(`${onde}: nulo`);
  if (valor === undefined) return c.erro(`${onde}: indefinido`);
  if (typeof valor === "string") {
    if (valor.trim() === "") c.erro(`${onde}: texto vazio`);
    else if (FICTICIO.test(valor)) c.erro(`${onde}: texto de exemplo (${valor})`);
  } else if (typeof valor === "number") {
    if (!Number.isFinite(valor)) c.erro(`${onde}: número inválido`);
  } else if (Array.isArray(valor)) {
    if (valor.length === 0) c.erro(`${onde}: lista vazia`);
    valor.forEach((v, i) => semVazioNemFicticio(c, v, `${onde}[${i}]`));
  } else if (typeof valor === "object") {
    const chaves = Object.keys(valor);
    if (chaves.length === 0) c.erro(`${onde}: objeto vazio`);
    for (const k of chaves) semVazioNemFicticio(c, (valor as Objeto)[k], `${onde}.${k}`);
  }
}

function conferirOferta(c: Coletor, oferta: Objeto, onde: string): void {
  c.tipo(oferta, "Offer", onde);
  const item = c.objeto(oferta["itemOffered"], `${onde}.itemOffered`);
  if (item) conferirNo(c, item, `${onde}.itemOffered`);
  if ("price" in oferta) {
    if (!/^\d+(\.\d{2})?$/.test(String(oferta["price"])) || !(Number(oferta["price"]) > 0))
      c.erro(`${onde}: preço inválido (${String(oferta["price"])})`);
    if (oferta["priceCurrency"] !== "BRL") c.erro(`${onde}: moeda devia ser BRL`);
  }
}

function conferirEmpresa(c: Coletor, no: Objeto, onde: string): void {
  c.texto(no, "name", onde);
  c.url(no["url"], `${onde}.url`, true);
  const endereco = c.objeto(no["address"], `${onde}.address`);
  if (endereco) {
    c.tipo(endereco, "PostalAddress", `${onde}.address`);
    if (endereco["addressCountry"] !== "BR") c.erro(`${onde}.address: addressCountry devia ser BR`);
  }
  if ("image" in no) c.url(no["image"], `${onde}.image`);
  if ("hasOfferCatalog" in no) {
    const catalogo = c.objeto(no["hasOfferCatalog"], `${onde}.hasOfferCatalog`);
    if (catalogo) {
      c.tipo(catalogo, "OfferCatalog", `${onde}.hasOfferCatalog`);
      c.lista(catalogo["itemListElement"], `${onde}.hasOfferCatalog.itemListElement`).forEach(
        (o, i) => {
          const oferta = c.objeto(o, `${onde}.hasOfferCatalog[${i}]`);
          if (oferta) conferirOferta(c, oferta, `${onde}.hasOfferCatalog[${i}]`);
        },
      );
    }
  }
  if ("potentialAction" in no) {
    const acao = c.objeto(no["potentialAction"], `${onde}.potentialAction`);
    if (acao) {
      c.tipo(acao, "ReserveAction", `${onde}.potentialAction`);
      const alvo = c.objeto(acao["target"], `${onde}.potentialAction.target`);
      if (alvo) c.url(alvo["urlTemplate"], `${onde}.potentialAction.target.urlTemplate`, true);
    }
  }
  // o perfil não traz avaliações: nota seria dado falso
  c.semInventar(no, onde);
}

function conferirSoftware(c: Coletor, no: Objeto, onde: string, ctx: ContextoSeo): void {
  c.texto(no, "name", onde);
  c.texto(no, "applicationCategory", onde);
  c.texto(no, "operatingSystem", onde);
  c.url(no["url"], `${onde}.url`, true);
  // Contrato schema.org, NÃO elegibilidade ao resultado avançado do Google: o
  // Google exige offers E nota/review para "Software App", e o Brizu não tem
  // avaliações reais de clientes. Sem fonte verdadeira, nota nenhuma.
  c.semInventar(no, onde);
  const ofertas = c.objeto(no["offers"], `${onde}.offers`);
  if (!ofertas) return;
  const tipos = tiposDe(ofertas);
  if (tipos.length !== 1 || !["Offer", "AggregateOffer"].includes(tipos[0]!))
    c.erro(`${onde}.offers: @type devia ser Offer ou AggregateOffer`);
  if (ofertas["priceCurrency"] !== "BRL") c.erro(`${onde}.offers: moeda devia ser BRL`);
  if (tipos[0] !== "AggregateOffer") {
    if (!(Number(ofertas["price"]) > 0)) c.erro(`${onde}.offers.price: devia ser positivo`);
    return;
  }
  const menor = Number(ofertas["lowPrice"]);
  const maior = Number(ofertas["highPrice"]);
  if (!(menor > 0)) c.erro(`${onde}.offers.lowPrice: devia ser positivo`);
  if (!(maior >= menor)) c.erro(`${onde}.offers.highPrice: menor que lowPrice`);
  // o AggregateOffer resume os planos: a lista é obrigatória e bate com o catálogo
  const planos = c.lista(ofertas["offers"], `${onde}.offers.offers`);
  if (ofertas["offerCount"] !== planos.length)
    c.erro(`${onde}.offers.offerCount: devia ser ${planos.length}`);
  const precos = planos.map((o, i) => {
    const plano = c.objeto(o, `${onde}.offers.offers[${i}]`);
    if (!plano) return NaN;
    c.tipo(plano, "Offer", `${onde}.offers.offers[${i}]`);
    if (plano["priceCurrency"] !== "BRL")
      c.erro(`${onde}.offers.offers[${i}]: moeda devia ser BRL`);
    c.url(plano["url"], `${onde}.offers.offers[${i}].url`, true);
    return Number(plano["price"]);
  });
  if (precos.length && Math.min(...precos) !== menor)
    c.erro(`${onde}.offers.lowPrice: não é o menor preço dos planos`);
  if (precos.length && Math.max(...precos) !== maior)
    c.erro(`${onde}.offers.highPrice: não é o maior preço dos planos`);
  if (JSON.stringify(precos) !== JSON.stringify([...ctx.precosDosPlanos]))
    c.erro(
      `${onde}.offers.offers: preços ${JSON.stringify(precos)} diferem do catálogo ${JSON.stringify(ctx.precosDosPlanos)}`,
    );
}

/** Organização que publica (Blog e BlogPosting): nome, URL do site e logo que existe. */
function conferirPublicador(c: Coletor, valor: unknown, onde: string): void {
  const org = c.objeto(valor, onde);
  if (!org) return;
  c.tipo(org, "Organization", onde);
  c.texto(org, "name", onde);
  c.url(org["url"], `${onde}.url`, true);
  const logo = c.objeto(org["logo"], `${onde}.logo`);
  if (!logo) return;
  c.tipo(logo, "ImageObject", `${onde}.logo`);
  const urlDoLogo = c.url(logo["url"], `${onde}.logo.url`, true);
  if (urlDoLogo) c.arquivos.push(new URL(urlDoLogo).pathname);
}

/** Data ISO 8601 com hora (o Google pede datePublished com fuso). */
function dataIso(c: Coletor, valor: unknown, onde: string): number | undefined {
  if (typeof valor !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(valor)) {
    c.erro(`${onde}: devia ser data ISO 8601 com hora (veio ${JSON.stringify(valor)})`);
    return undefined;
  }
  const ms = Date.parse(valor);
  if (!Number.isFinite(ms)) c.erro(`${onde}: data inválida (${valor})`);
  return ms;
}

function conferirPost(c: Coletor, no: Objeto, onde: string): void {
  c.texto(no, "headline", onde);
  if (typeof no["headline"] === "string" && no["headline"].length > 110)
    c.erro(`${onde}: headline passa de 110 caracteres`);
  c.texto(no, "description", onde);
  c.url(no["url"], `${onde}.url`, true);
  c.url(no["mainEntityOfPage"], `${onde}.mainEntityOfPage`, true);
  const publicado = dataIso(c, no["datePublished"], `${onde}.datePublished`);
  if ("dateModified" in no) {
    const modificado = dataIso(c, no["dateModified"], `${onde}.dateModified`);
    if (publicado !== undefined && modificado !== undefined && modificado < publicado)
      c.erro(`${onde}: dateModified antes de datePublished`);
  }
  if ("image" in no)
    c.lista(no["image"], `${onde}.image`).forEach((u, i) => c.url(u, `${onde}.image[${i}]`));
  const autor = c.objeto(no["author"], `${onde}.author`);
  if (autor) {
    const tipos = tiposDe(autor);
    if (tipos.length !== 1 || !["Person", "Organization"].includes(tipos[0]!))
      c.erro(`${onde}.author: @type devia ser Person ou Organization`);
    c.texto(autor, "name", `${onde}.author`);
  }
  conferirPublicador(c, no["publisher"], `${onde}.publisher`);
  c.semInventar(no, onde);
}

/** Campos obrigatórios por tipo (schema.org e o que o Google pede de cada campo). */
function conferirNo(c: Coletor, no: Objeto, onde: string, ctx?: ContextoSeo): void {
  const tipos = tiposDe(no);
  if (tipos.length === 0) return c.erro(`${onde}: sem @type`);
  if (tipos.every((t) => TIPOS_DE_EMPRESA.has(t))) return conferirEmpresa(c, no, onde);
  if (tipos.length !== 1) return c.erro(`${onde}: vários @type fora de empresa`);
  switch (tipos[0]) {
    case "Organization": {
      c.texto(no, "name", onde);
      c.url(no["url"], `${onde}.url`, true);
      const logo = c.objeto(no["logo"], `${onde}.logo`);
      const urlDoLogo = logo ? c.url(logo["url"], `${onde}.logo.url`, true) : undefined;
      if (urlDoLogo) c.arquivos.push(new URL(urlDoLogo).pathname);
      return;
    }
    case "SoftwareApplication":
      if (ctx) return conferirSoftware(c, no, onde, ctx);
      return c.erro(`${onde}: SoftwareApplication aninhado não esperado`);
    case "WebSite": {
      c.texto(no, "name", onde);
      c.url(no["url"], `${onde}.url`, true);
      if (!("potentialAction" in no)) return;
      const busca = c.objeto(no["potentialAction"], `${onde}.potentialAction`);
      if (!busca) return;
      c.tipo(busca, "SearchAction", `${onde}.potentialAction`);
      const alvo = c.url(busca["target"], `${onde}.potentialAction.target`, true);
      if (alvo && !alvo.includes("{search_term_string}"))
        c.erro(`${onde}: alvo da busca sem o termo`);
      if (busca["query-input"] !== "required name=search_term_string")
        c.erro(`${onde}: query-input devia ser "required name=search_term_string"`);
      return;
    }
    case "FAQPage":
      c.lista(no["mainEntity"], `${onde}.mainEntity`).forEach((q, i) => {
        const pergunta = c.objeto(q, `${onde}.mainEntity[${i}]`);
        if (!pergunta) return;
        c.tipo(pergunta, "Question", `${onde}.mainEntity[${i}]`);
        c.texto(pergunta, "name", `${onde}.mainEntity[${i}]`);
        const resposta = c.objeto(pergunta["acceptedAnswer"], `${onde}.mainEntity[${i}]`);
        if (!resposta) return;
        c.tipo(resposta, "Answer", `${onde}.mainEntity[${i}].acceptedAnswer`);
        c.texto(resposta, "text", `${onde}.mainEntity[${i}].acceptedAnswer`);
      });
      return;
    case "BreadcrumbList":
      c.lista(no["itemListElement"], `${onde}.itemListElement`).forEach((e, i) => {
        const item = c.objeto(e, `${onde}.itemListElement[${i}]`);
        if (!item) return;
        c.tipo(item, "ListItem", `${onde}.itemListElement[${i}]`);
        if (item["position"] !== i + 1) c.erro(`${onde}: posições 1..n fora de ordem`);
        c.texto(item, "name", `${onde}.itemListElement[${i}]`);
        c.url(item["item"], `${onde}.itemListElement[${i}].item`, true);
      });
      return;
    case "Blog":
      c.texto(no, "name", onde);
      c.url(no["url"], `${onde}.url`, true);
      return conferirPublicador(c, no["publisher"], `${onde}.publisher`);
    case "BlogPosting":
      return conferirPost(c, no, onde);
    case "Service":
      return c.texto(no, "name", onde);
    default:
      return c.erro(`${onde}: tipo schema.org sem regra: ${tipos[0]}`);
  }
}

/** Parse de cada bloco JSON-LD e conferência completa. */
export function conferirJsonLd(
  pagina: Pick<PaginaLida, "nome" | "cabeca">,
  ctx: ContextoSeo,
): Resultado & { blocos: Objeto[] } {
  const c = new Coletor(ctx);
  const blocos: Objeto[] = [];
  pagina.cabeca.jsonLd.forEach((cru, i) => {
    const onde = `${pagina.nome}: JSON-LD #${i + 1}`;
    if (typeof cru !== "string" || cru.trim() === "") return c.erro(`${onde}: sem conteúdo`);
    // `</script>` vindo de cadastro não pode fechar a tag (jsonLdSeguro escapa)
    if (cru.includes("<")) c.erro(`${onde}: "<" cru dentro do JSON-LD`);
    let bloco: unknown;
    try {
      bloco = JSON.parse(cru);
    } catch {
      return c.erro(`${onde}: JSON inválido`);
    }
    const no = c.objeto(bloco, onde);
    if (!no) return;
    blocos.push(no);
    if (no["@context"] !== "https://schema.org") c.erro(`${onde}: @context`);
    semVazioNemFicticio(c, no, onde);
    conferirNo(c, no, onde, ctx);
  });
  // "@id" repetido na mesma página funde nós diferentes num só
  const ids = blocos.map((b) => b["@id"]).filter(Boolean);
  if (new Set(ids).size !== ids.length) c.erro(`${pagina.nome}: @id repetido`);
  return { problemas: c.problemas, arquivos: c.arquivos, blocos };
}

/** title, description, canonical, og:* e twitter:* de uma página. */
export function conferirMetadados(pagina: PaginaLida, ctx: ContextoSeo): Resultado {
  const c = new Coletor(ctx);
  const { nome, cabeca } = pagina;
  const meta = (k: string) => cabeca.meta.get(k);
  if (!cabeca.titulo?.trim()) c.erro(`${nome}: sem title`);
  if (!meta("description")?.trim()) c.erro(`${nome}: sem description`);
  if (cabeca.canonicos.length !== 1)
    c.erro(`${nome}: ${cabeca.canonicos.length} canonical (devia ser 1)`);
  else if (cabeca.canonicos[0] !== `${ctx.origem}${pagina.canonical}`)
    c.erro(
      `${nome}: canonical ${cabeca.canonicos[0]} (devia ser ${ctx.origem}${pagina.canonical})`,
    );
  if (meta("og:url") !== `${ctx.origem}${pagina.path}`) c.erro(`${nome}: og:url ${meta("og:url")}`);
  if (meta("og:title") !== cabeca.titulo) c.erro(`${nome}: og:title diferente do title`);
  if (meta("twitter:title") !== cabeca.titulo) c.erro(`${nome}: twitter:title diferente do title`);
  if (meta("og:description") !== meta("description"))
    c.erro(`${nome}: og:description diferente da description`);
  const imagem = c.url(meta("og:image"), `${nome}: og:image`);
  if (imagem) {
    if (meta("twitter:image") !== imagem) c.erro(`${nome}: twitter:image diferente da og:image`);
    // prévia de compartilhamento só com imagem nossa: arquivo de public/ ou a
    // foto permanente da empresa (link externo vence ou some)
    const url = new URL(imagem);
    if (url.origin !== ctx.origem) c.erro(`${nome}: og:image fora do domínio (${imagem})`);
    else if (!url.pathname.startsWith(PREFIXO_FOTO_DA_LOJA)) c.arquivos.push(url.pathname);
  }
  return { problemas: c.problemas, arquivos: c.arquivos };
}

/** title e description únicos entre as páginas e nenhum herdado da raiz. */
export function conferirUnicidade(paginas: PaginaLida[], tituloDaRaiz?: string): string[] {
  const problemas: string[] = [];
  for (const p of paginas)
    if (tituloDaRaiz && p.cabeca.titulo === tituloDaRaiz)
      problemas.push(`${p.nome}: title genérico da raiz`);
  const repetidos = (valores: Array<string | undefined>) =>
    valores.filter((v, i) => v !== undefined && valores.indexOf(v) !== i);
  for (const t of repetidos(paginas.map((p) => p.cabeca.titulo)))
    problemas.push(`title repetido: ${t}`);
  for (const d of repetidos(paginas.map((p) => p.cabeca.meta.get("description"))))
    problemas.push(`description repetida: ${d}`);
  return problemas;
}

// ---------------------------------------------------------------- robots.txt

type Regra = { permitir: boolean; caminho: string };

/** Regras Allow/Disallow (o robots.txt do Brizu tem um grupo só, com todos os robôs). */
export function regrasDoRobots(robotsTxt: string): Regra[] {
  const regras: Regra[] = [];
  for (const linha of robotsTxt.split(/\r?\n/)) {
    const m = /^(Allow|Disallow):\s*(\S*)/i.exec(linha.trim());
    if (m && m[2]) regras.push({ permitir: m[1]!.toLowerCase() === "allow", caminho: m[2] });
  }
  return regras;
}

/** Caminho de regra do robots.txt casa com o início do caminho; `*` e `$` (RFC 9309). */
export function casaRegra(regra: string, caminho: string): boolean {
  const ancorada = regra.endsWith("$");
  const corpo = (ancorada ? regra.slice(0, -1) : regra)
    .split("*")
    .map((parte) => parte.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${corpo}${ancorada ? "$" : ""}`).test(caminho);
}

/** Regra mais longa que casa vence; empate fica com Allow (RFC 9309). */
export function robotsPermite(robotsTxt: string, caminho: string): boolean {
  let melhor: Regra | undefined;
  for (const r of regrasDoRobots(robotsTxt)) {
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

/**
 * robots da página coerente com o robots.txt e com o sitemap. `noSitemap`:
 * a página está no sitemap? `undefined` = não dá para saber aqui (a empresa
 * no unit entra pelo banco; o lado do banco é provado em tests/sql).
 */
export function conferirIndexacao(
  pagina: PaginaLida,
  robotsTxt: string,
  noSitemap: boolean | undefined,
): string[] {
  const problemas: string[] = [];
  const { nome, path } = pagina;
  const robots = pagina.cabeca.meta.get("robots") ?? "";
  const indexavel = !/noindex/i.test(robots);
  // bloqueada no robots.txt, o buscador nem lê o noindex/canonical da página
  if (!robotsPermite(robotsTxt, path)) problemas.push(`${nome}: ${path} bloqueada no robots.txt`);
  const imagem = pagina.cabeca.meta.get("og:image");
  if (imagem) {
    // URL inválida já é problema em conferirMetadados; aqui só não pode derrubar o teste
    const caminho = URL.canParse(imagem) ? new URL(imagem).pathname : "";
    if (caminho.startsWith(PREFIXO_FOTO_DA_LOJA) && !robotsPermite(robotsTxt, caminho))
      problemas.push(`${nome}: foto da empresa bloqueada no robots.txt`);
  }
  if (pagina.foraDoSitemap) {
    if (noSitemap === true) problemas.push(`${nome}: não devia estar no sitemap`);
    return problemas;
  }
  if (pagina.exigeIndex && !indexavel) problemas.push(`${nome}: robots "${robots}"`);
  if (noSitemap === false && indexavel) problemas.push(`${nome}: indexável mas fora do sitemap`);
  if (noSitemap === true && !indexavel) problemas.push(`${nome}: noindex mas no sitemap`);
  return problemas;
}
