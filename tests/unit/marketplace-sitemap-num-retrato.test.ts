import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * R22 (pendências do TEC-16): perfis e cidades do sitemap saem de UMA consulta
 * no banco, num retrato só (public.brizu_sitemap_do_marketplace, migração
 * 2350), chamada só pelo servidor (EXECUTE só para service_role). A resposta é
 * conferida linha a linha: a linha fora do contrato fica de fora e o que passa
 * do teto é cortado, cada corte vira um aviso (parte, motivo, quantos) e o
 * resto é publicado. O 503 fica só para falha real de banco (decisão do
 * orquestrador, 2026-12-10).
 */

const rpcs: Array<{ nome: string; args: unknown }> = [];
let resposta: { data: unknown; error: unknown } = { data: null, error: null };

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => {
      throw new Error("o sitemap não lê tabela com a chave de serviço, só a consulta");
    },
    rpc: (nome: string, args: unknown) => {
      rpcs.push({ nome, args });
      return Promise.resolve(resposta);
    },
  },
}));

const perfil = (slug: string, atualizado: string | null = null) => ({ slug, atualizado });
const par = (
  uf: string,
  cidade: string | null,
  lojas: number,
  atualizado: string | null = null,
) => ({
  uf,
  cidade,
  lojas,
  atualizado,
});

describe("sitemap num retrato só (R22)", () => {
  beforeEach(() => {
    rpcs.length = 0;
    resposta = { data: { perfis: [], lugares: [] }, error: null };
  });

  it("uma chamada traz perfis e cidades, com os tipos do produto, os tetos e os reservados", async () => {
    const { marketplaceSitemapEntries } = await import("@/lib/marketplace/sitemap.server");
    const { MAXIMO_DE_PERFIS, MAXIMO_DE_LUGARES } = await import("@/lib/marketplace/sitemap");
    const { CURRENT_VERTICAL } = await import("@/lib/marketplace/current-vertical");
    const { SLUGS_RESERVADOS } = await import("@/lib/loja/slugs-reservados");
    resposta = {
      data: {
        perfis: [perfil("loja-a", "2026-11-02T10:00:00+00:00"), perfil("loja-b")],
        lugares: [
          par("sp", "registro", 3, "2026-11-01T10:00:00+00:00"),
          par("sp", "sao-paulo", 900),
          par("mg", "lins", 1),
        ],
      },
      error: null,
    };
    const { entradas, avisos } = await marketplaceSitemapEntries();
    expect(entradas.map((e) => e.path)).toEqual([
      "/loja-a",
      "/loja-b",
      "/sou-cliente/uf/sp",
      "/buscar/sp/registro",
      "/buscar/sp/sao-paulo",
      "/sou-cliente/uf/mg",
    ]);
    expect(entradas[0]?.lastmod).toBe("2026-11-02");
    expect(avisos).toEqual([]);
    expect(rpcs).toEqual([
      {
        nome: "brizu_sitemap_do_marketplace",
        args: {
          _tipos: [...CURRENT_VERTICAL.businessTypes],
          _maximo_de_perfis: MAXIMO_DE_PERFIS,
          _maximo_de_lugares: MAXIMO_DE_LUGARES,
          _slugs_reservados: [...SLUGS_RESERVADOS],
        },
      },
    ]);
  });

  it("só a falha do banco derruba o sitemap", async () => {
    const { marketplaceSitemapEntries } = await import("@/lib/marketplace/sitemap.server");
    const { FalhaAoMontarSitemap } = await import("@/lib/marketplace/sitemap");
    resposta = { data: null, error: { message: "fora" } };
    await expect(marketplaceSitemapEntries()).rejects.toBeInstanceOf(FalhaAoMontarSitemap);
    // resposta nula sem erro também é falha de leitura (nada de 200 sem o marketplace)
    resposta = { data: null, error: null };
    await expect(marketplaceSitemapEntries()).rejects.toBeInstanceOf(FalhaAoMontarSitemap);
  });

  it("acima do teto: publica até o teto e avisa quantos ficaram de fora", async () => {
    const {
      lerRespostaDoSitemap,
      MAXIMO_DE_PERFIS,
      MAXIMO_DE_LUGARES,
      MAXIMO_DE_POSTS,
      LIMITE_DE_URLS,
    } = await import("@/lib/marketplace/sitemap");
    // pior caso: perfis + cidades + 676 UFs (quaisquer duas letras) + páginas
    // fixas + posts cabem num arquivo
    expect(MAXIMO_DE_LUGARES).toBeGreaterThanOrEqual(5_570);
    expect(
      MAXIMO_DE_PERFIS + MAXIMO_DE_LUGARES + 26 * 26 + 20 + MAXIMO_DE_POSTS,
    ).toBeLessThanOrEqual(LIMITE_DE_URLS);
    const muitos = (n: number) => Array.from({ length: n }, (_, i) => perfil(`loja-${i}`));
    const pares = (n: number) => Array.from({ length: n }, (_, i) => par("sp", `cidade-${i}`, 1));

    const justo = lerRespostaDoSitemap({
      perfis: muitos(MAXIMO_DE_PERFIS),
      lugares: pares(MAXIMO_DE_LUGARES),
    });
    expect(justo.perfis).toHaveLength(MAXIMO_DE_PERFIS);
    expect(justo.lugares).toHaveLength(MAXIMO_DE_LUGARES);
    expect(justo.avisos).toEqual([]);

    // o banco devolve um a mais quando passa do teto
    const passou = lerRespostaDoSitemap({
      perfis: muitos(MAXIMO_DE_PERFIS + 1),
      lugares: pares(MAXIMO_DE_LUGARES + 1),
    });
    expect(passou.perfis).toHaveLength(MAXIMO_DE_PERFIS);
    expect(passou.lugares).toHaveLength(MAXIMO_DE_LUGARES);
    expect(passou.avisos).toEqual([
      { parte: "perfis", motivo: "acima_do_teto", descartados: 1 },
      { parte: "cidades", motivo: "acima_do_teto", descartados: 1 },
    ]);
  });
});

describe("contrato da resposta: a linha ruim fica de fora, o resto é publicado", () => {
  it("resposta inteira fora do formato é falha (503 preserva a indexação; 200 vazio não)", async () => {
    const { lerRespostaDoSitemap, FalhaAoMontarSitemap } =
      await import("@/lib/marketplace/sitemap");
    for (const ruim of [
      null,
      [],
      7,
      { perfis: [] },
      { lugares: [] },
      { perfis: {}, lugares: [] },
      { perfis: [], lugares: null },
      { perfis: [], lugares: [], extra: 1 },
    ]) {
      expect(() => lerRespostaDoSitemap(ruim), JSON.stringify(ruim)).toThrow(FalhaAoMontarSitemap);
    }
    // nenhuma linha no contrato também: é o contrato que mudou, não uma linha ruim
    expect(() =>
      lerRespostaDoSitemap({ perfis: [{ slug: "a", atualizado: null, extra: 1 }], lugares: [] }),
    ).toThrow(/nenhum item no contrato/);
    expect(() =>
      lerRespostaDoSitemap({ perfis: [], lugares: [{ uf: "sp", cidade: "x", lojas: 1 }] }),
    ).toThrow(/nenhum item no contrato/);
    // listas vazias são válidas (loja nenhuma ainda)
    expect(lerRespostaDoSitemap({ perfis: [], lugares: [] })).toEqual({
      perfis: [],
      lugares: [],
      avisos: [],
    });
  });

  it("perfis", async () => {
    const { lerRespostaDoSitemap } = await import("@/lib/marketplace/sitemap");
    const bom = perfil("loja-boa");
    const ruins: unknown[] = [
      null,
      [],
      { slug: "loja-x" },
      { ...bom, slug: "Maiuscula" },
      { ...bom, slug: "com/barra" },
      { ...bom, slug: "a".repeat(161) },
      { ...bom, slug: "" },
      { ...bom, atualizado: 5 },
      { ...bom, atualizado: "ontem</lastmod>" },
      { ...bom, atualizado: "2026-99-99T00:00:00+00:00" },
      { ...bom, atualizado: "2026-02-31T00:00:00+00:00" },
      { ...bom, atualizado: "2026-12-10Tlixo" },
      { ...bom, atualizado: "2026-12-10T07:05:00" },
      { ...bom, extra: true },
    ];
    for (const ruim of ruins) {
      const lido = lerRespostaDoSitemap({ perfis: [bom, ruim], lugares: [] });
      expect(lido.perfis, JSON.stringify(ruim)).toEqual([{ slug: "loja-boa", updated_at: null }]);
      expect(lido.avisos).toEqual([
        { parte: "perfis", motivo: "fora_do_contrato", descartados: 1 },
      ]);
    }
    // todos juntos: um aviso só, com a contagem
    expect(lerRespostaDoSitemap({ perfis: [bom, ...ruins], lugares: [] }).avisos).toEqual([
      { parte: "perfis", motivo: "fora_do_contrato", descartados: ruins.length },
    ]);
    // como o Postgres serializa: com e sem fração, Z ou deslocamento
    for (const atualizado of [
      "2026-12-10T07:05:00.669507+00:00",
      "2026-12-10T07:05:00+00:00",
      "2024-02-29T00:00:00Z",
      "2026-12-10T07:05:00.1-03:00",
    ]) {
      expect(
        lerRespostaDoSitemap({ perfis: [perfil("loja-boa", atualizado)], lugares: [] }).perfis,
        atualizado,
      ).toHaveLength(1);
    }
  });

  it("cidades", async () => {
    const { lerRespostaDoSitemap } = await import("@/lib/marketplace/sitemap");
    const bom = par("rj", "niteroi", 3);
    for (const ruim of [
      null,
      7,
      [],
      { ...bom, uf: 3 },
      { ...bom, uf: "RJ" },
      { ...bom, uf: " rj" },
      { ...bom, cidade: "" },
      { ...bom, cidade: "Niteroi" },
      { ...bom, lojas: 0 },
      { ...bom, lojas: 2.5 },
      { ...bom, lojas: "3" },
      { ...bom, atualizado: 5 },
      { ...bom, atualizado: "2026" },
      { uf: "rj", cidade: "niteroi", lojas: 3 },
      { ...bom, extra: 1 },
    ]) {
      const lido = lerRespostaDoSitemap({ perfis: [], lugares: [bom, ruim] });
      expect(lido.lugares, JSON.stringify(ruim)).toEqual([
        { state: "rj", city_slug: "niteroi", lojas: 3, updated_at: null },
      ]);
      expect(lido.avisos).toEqual([
        { parte: "cidades", motivo: "fora_do_contrato", descartados: 1 },
      ]);
    }
  });

  it("cidade nula: a loja conta só para a UF (a página da UF a lista)", async () => {
    const { lerRespostaDoSitemap, buildMarketplaceSitemapEntries } =
      await import("@/lib/marketplace/sitemap");
    const { lugares, avisos } = lerRespostaDoSitemap({
      perfis: [],
      lugares: [par("pi", null, 4)],
    });
    expect(avisos).toEqual([]);
    expect(buildMarketplaceSitemapEntries([], lugares).map((e) => e.path)).toEqual([
      "/sou-cliente/uf/pi",
    ]);
  });
});

describe("a chave de serviço não vai para o cliente", () => {
  it("só o módulo .server usa client.server; a rota o carrega dentro do GET", () => {
    const puro = readFileSync("src/lib/marketplace/sitemap.ts", "utf8");
    expect(puro).not.toMatch(/client\.server|supabaseAdmin/);
    const servidor = readFileSync("src/lib/marketplace/sitemap.server.ts", "utf8");
    expect(servidor).toMatch(/from "@\/integrations\/supabase\/client\.server"/);
    const rota = readFileSync("src/routes/sitemap[.]xml.ts", "utf8");
    // nada de import estático do módulo do servidor no topo da rota
    expect(rota).not.toMatch(/^import[^;]*\.server"/m);
    const get = rota.indexOf("GET: async");
    expect(get).toBeGreaterThan(0);
    expect(rota.indexOf('await import("@/lib/conteudo/sitemap-do-site.server")')).toBeGreaterThan(
      get,
    );
  });
});

describe("montagem do sitemap", () => {
  const montagem = readFileSync("src/lib/conteudo/sitemap-do-site.server.ts", "utf8");

  it("acima de LIMITE_DE_URLS corta o arquivo e avisa (nunca 503 por volume)", async () => {
    const { cortarNoLimiteDeUrls, LIMITE_DE_URLS } = await import("@/lib/marketplace/sitemap");
    const muitas = Array.from({ length: LIMITE_DE_URLS + 3 }, (_, i) => ({ path: `/x-${i}` }));
    const { entradas, avisos } = cortarNoLimiteDeUrls(muitas);
    expect(entradas).toHaveLength(LIMITE_DE_URLS);
    expect(entradas[0]?.path).toBe("/x-0");
    expect(avisos).toEqual([{ parte: "arquivo", motivo: "acima_do_teto", descartados: 3 }]);
    expect(cortarNoLimiteDeUrls(muitas.slice(0, 10)).avisos).toEqual([]);
    // a montagem corta antes de montar o XML, registra o aviso e não responde 503 por isso
    const corte = montagem.indexOf("cortarNoLimiteDeUrls(");
    expect(corte).toBeGreaterThan(0);
    expect(corte).toBeLessThan(
      montagem.indexOf("renderSitemapXml(siteOrigin(), cortado.entradas)"),
    );
    expect(montagem).not.toMatch(/LIMITE_DE_URLS/);
  });

  it("degradado: log de erro estruturado com os avisos (o cache curto está em sitemap-em-cache)", () => {
    expect(montagem).toMatch(/console\.error\("\[sitemap\] degradado: itens fora do arquivo", \{/);
    expect(montagem).toMatch(/avisos,\s*publicadas: cortado\.entradas\.length/);
    expect(montagem).toMatch(/degradado: avisos\.length > 0/);
  });

  it("falha do banco no blog derruba o sitemap como lojas e cidades (o único 503)", () => {
    expect(montagem).toMatch(
      /if \(error \|\| data == null\) throw new FalhaAoMontarSitemap\("os posts do blog"\);/,
    );
    // só post com página entra na consulta (o teto conta só esses)
    expect(montagem).toMatch(/\.not\("slug", "is", null\)\s*\.neq\("slug", ""\)/);
    expect(montagem).toMatch(/Promise\.all\(\[marketplaceSitemapEntries\(\), blogEntries\(\)\]\)/);
    expect(montagem).not.toMatch(/blogEntries\(\)\.catch/);
    expect(montagem).toMatch(/return lerPostsDoBlog\(data\);/);
    // o blog lê exatamente as colunas do contrato, e um a mais que o teto
    expect(montagem).toMatch(/\.select\("slug, published_at, updated_at"\)/);
    expect(montagem).toMatch(/\.limit\(MAXIMO_DE_POSTS \+ 1\)/);
  });

  it("posts do blog: o post ruim fica de fora, o resto é publicado", async () => {
    const { lerPostsDoBlog, MAXIMO_DE_POSTS } = await import("@/lib/marketplace/sitemap");
    const bom = {
      slug: "como-cuidar-da-barba",
      published_at: "2026-11-02T10:00:00+00:00",
      updated_at: null,
    };
    const publicado = {
      path: "/blog/como-cuidar-da-barba",
      lastmod: "2026-11-02",
      changefreq: "monthly",
      priority: "0.7",
    };
    // slug nulo ou vazio fora do contrato (viraria /blog/, o índice): fora, com aviso
    for (const semSlug of [
      { ...bom, slug: null },
      { ...bom, slug: "" },
      { ...bom, slug: "", extra: 1 },
    ]) {
      expect(lerPostsDoBlog([bom, semSlug]), JSON.stringify(semSlug)).toEqual({
        entradas: [publicado],
        avisos: [{ parte: "posts", motivo: "fora_do_contrato", descartados: 1 }],
      });
    }
    // slug fora do comum vai codificado (abre a rota de um segmento só)
    expect(lerPostsDoBlog([{ ...bom, slug: "a b/c?d" }]).entradas[0]?.path).toBe(
      "/blog/a%20b%2Fc%3Fd",
    );
    // teto: 500 cabem; 501 (a rota pede um a mais) corta e avisa
    const posts = (n: number) => Array.from({ length: n }, (_, i) => ({ ...bom, slug: `p-${i}` }));
    expect(lerPostsDoBlog(posts(MAXIMO_DE_POSTS)).avisos).toEqual([]);
    const passou = lerPostsDoBlog(posts(MAXIMO_DE_POSTS + 1));
    expect(passou.entradas).toHaveLength(MAXIMO_DE_POSTS);
    expect(passou.avisos).toEqual([{ parte: "posts", motivo: "acima_do_teto", descartados: 1 }]);
    for (const ruim of [
      null,
      { ...bom, updated_at: "ontem" },
      { ...bom, published_at: "2026-02-31T00:00:00+00:00" },
      { ...bom, slug: 7 },
      { ...bom, extra: 1 },
      { slug: "x", published_at: null },
    ]) {
      expect(lerPostsDoBlog([bom, ruim]), JSON.stringify(ruim)).toEqual({
        entradas: [publicado],
        avisos: [{ parte: "posts", motivo: "fora_do_contrato", descartados: 1 }],
      });
    }
    // lista inteira fora do formato, ou sem nenhum post no contrato: falha
    const { FalhaAoMontarSitemap } = await import("@/lib/marketplace/sitemap");
    expect(() => lerPostsDoBlog({})).toThrow(FalhaAoMontarSitemap);
    expect(() => lerPostsDoBlog([{ ...bom, extra: 1 }])).toThrow(/nenhum item no contrato/);
    expect(lerPostsDoBlog([])).toEqual({ entradas: [], avisos: [] });
  });

  it("o XML escapa o endereço", async () => {
    const { renderSitemapXml } = await import("@/lib/marketplace/sitemap");
    const xml = renderSitemapXml("https://brizu.test", [{ path: "/a&b<c>'d\"" }]);
    expect(xml).toContain("<loc>https://brizu.test/a&amp;b&lt;c&gt;&apos;d&quot;</loc>");
  });
});
