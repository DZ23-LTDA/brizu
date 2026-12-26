import { readFileSync } from "node:fs";
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { citySlug } from "@/lib/marketplace/verticals";

/*
 * TEC-16: a busca por cidade do marketplace filtra NO BANCO, antes do limite de
 * 200 linhas; falha de leitura não vira "cidade sem negócios"; o sitemap só
 * publica cidade que a página lista.
 */

const listMarketplaceShops = vi.fn();
vi.mock("@/lib/marketplace/marketplace.functions", () => ({
  listMarketplaceShops: (...args: unknown[]) => listMarketplaceShops(...args),
}));

const PROVA_SQL = "tests/sql/marketplace-cidade-antes-do-limite.sql";

describe("slug da cidade: banco e app iguais", () => {
  it("cada par conferido pela prova SQL dá o mesmo slug em citySlug()", () => {
    const prova = readFileSync(PROVA_SQL, "utf8");
    const bloco = prova.slice(prova.indexOf("FROM (VALUES"), prova.indexOf(") AS t(nome, slug)"));
    const pares = [...bloco.matchAll(/\('((?:[^']|'')*)', '((?:[^']|'')*)'\)/g)].map((m) => [
      (m[1] ?? "").replace(/''/g, "'"),
      (m[2] ?? "").replace(/''/g, "'"),
    ]);
    expect(pares.length).toBeGreaterThanOrEqual(20);
    for (const [nome, slug] of pares) expect(citySlug(nome), nome).toBe(slug);
    // e o caso do acento decomposto (e + U+0301) que a prova também confere
    expect(citySlug("Belém")).toBe("belem");
  });
});

describe("listMarketplaceShops filtra a cidade antes do limite", () => {
  const fonte = readFileSync("src/lib/marketplace/marketplace.functions.ts", "utf8");
  const corpo = fonte.slice(
    fonte.indexOf("export const listMarketplaceShops"),
    fonte.indexOf("type MarketplaceService = {"),
  );

  it("o city_slug entra na consulta antes de .limit(), com desempate estável", () => {
    const filtro = corpo.indexOf('query = query.eq("city_slug", wanted)');
    const limite = corpo.indexOf(".limit(data.limit ?? MAX_ROWS)");
    expect(filtro).toBeGreaterThan(0);
    expect(limite).toBeGreaterThan(filtro);
    expect(corpo).toMatch(/\.order\("name"\)\s*(\/\/[^\n]*\n\s*)?\.order\("id"\)/);
  });

  it("não sobra filtro de cidade em JavaScript depois do limite", () => {
    expect(corpo).not.toMatch(/citySlug\(s\.city\)/);
  });
});

describe("página de lugar: vazio e falha são coisas diferentes", () => {
  beforeEach(() => listMarketplaceShops.mockReset());

  const lugar = { tipo: "uf-cidade", uf: "sp", cidade: "santa-barbara-d-oeste" } as const;
  const loja = {
    id: "1",
    slug: "zeta",
    name: "Zeta Barbearia",
    city: "Santa Bárbara d'Oeste",
    state: "SP",
  };

  function robots(head: { meta?: Array<{ name?: string; content?: string }> }) {
    return head.meta?.find((m) => m.name === "robots")?.content;
  }

  it("falha ao ler as lojas vira erro do loader (500), não lista vazia; e não fica no cache", async () => {
    const { carregarLugar, FalhaAoCarregarLugar } = await import("@/lib/marketplace/lugar");
    const qc = new QueryClient();
    listMarketplaceShops.mockResolvedValueOnce({ ok: false, error: "load_failed", shops: [] });
    await expect(carregarLugar(qc, lugar)).rejects.toBeInstanceOf(FalhaAoCarregarLugar);
    // a próxima tentativa lê de novo e mostra a loja
    listMarketplaceShops.mockResolvedValueOnce({
      ok: true,
      shops: [loja],
      cityName: loja.city,
      state: "SP",
    });
    const dados = await carregarLugar(qc, lugar);
    expect(dados.ok && dados.shops.map((s) => s.name)).toEqual(["Zeta Barbearia"]);
    expect(listMarketplaceShops).toHaveBeenLastCalledWith({
      data: { uf: "SP", cidade: "santa-barbara-d-oeste" },
    });
  });

  it("cidade lida com menos de 3 lojas sai do índice; com 3, fica indexável e nos dados estruturados (G4)", async () => {
    const { headDoLugar } = await import("@/lib/marketplace/lugar");
    const vazio = headDoLugar(lugar, { ok: true, shops: [], cityName: null, state: null });
    expect(robots(vazio)).toBe("noindex,follow");

    const dados = (n: number) => ({
      ok: true as const,
      shops: Array.from({ length: n }, (_, i) => ({ ...loja, id: `${loja.id}-${i}` })) as never,
      cityName: loja.city,
      state: "SP",
    });
    // uma ou duas lojas: a página lista (o JSON-LD traz a loja), mas fica fora do índice
    for (const n of [1, 2]) {
      const raso = headDoLugar(lugar, dados(n));
      expect(robots(raso)).toBe("noindex,follow");
      expect(JSON.stringify(raso.scripts)).toContain("Zeta Barbearia");
    }
    const cheio = headDoLugar(lugar, dados(3));
    expect(robots(cheio)).toMatch(/^index,follow/);
    expect(JSON.stringify(cheio.scripts)).toContain("Zeta Barbearia");
  });

  it("UF segue a regra anterior: fora do índice só sem nenhuma loja", async () => {
    const { headDoLugar } = await import("@/lib/marketplace/lugar");
    const uf = { tipo: "uf" as const, uf: "sp" };
    expect(robots(headDoLugar(uf, { ok: true, shops: [], cityName: null, state: null }))).toBe(
      "noindex,follow",
    );
    const umaLoja = headDoLugar(uf, {
      ok: true,
      shops: [loja] as never,
      cityName: null,
      state: "SP",
    });
    expect(robots(umaLoja)).toMatch(/^index,follow/);
  });
});

describe("tela de falha das páginas de lugar", () => {
  it("as três rotas de lugar têm a tela de falha em português, com Tentar novamente", () => {
    for (const rota of [
      "src/routes/buscar.$uf.$cidade.tsx",
      "src/routes/sou-cliente.$cidade.tsx",
      "src/routes/sou-cliente.uf.$uf.tsx",
    ]) {
      expect(readFileSync(rota, "utf8"), rota).toMatch(/errorComponent: LugarErro,/);
    }
    const tela = readFileSync("src/components/marketplace/lugar-erro.tsx", "utf8");
    expect(tela).toContain("Tentar novamente");
    expect(tela).toContain("não falta de negócios neste lugar");
  });
});

describe("sitemap e falhas", () => {
  it("o sitemap responde 503 sem cache quando lojas e cidades não carregam", () => {
    const rota = readFileSync("src/lib/conteudo/sitemap-do-site.server.ts", "utf8");
    expect(rota).not.toMatch(/marketplaceSitemapEntries\(\)\.catch/);
    expect(rota).toMatch(/status: 503/);
    expect(rota).toMatch(/"Retry-After": "300"/);
    expect(rota).toMatch(/"Cache-Control": "no-store"/);
  });
});
