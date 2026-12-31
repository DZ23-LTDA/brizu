import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

// R22: a lista de lojas sai (200) mesmo sem avaliações ou serviços, mas a falha
// tem de aparecer no log, senão ninguém fica sabendo.

type Servico = { id: string; shop_id: string; category: string };
const LOJA = { id: "1", slug: "zeta", name: "Zeta", business_type: "barbearia" };
/** Onde a API corta cada resposta, sem avisar (PGRST_DB_MAX_ROWS). */
const TETO_DA_API = 1000;
const estado = vi.hoisted(() => ({
  falhar: new Set<string>(),
  /** falha só a partir desta leitura de serviços (0 = nenhuma) */
  falharNaPagina: 0,
  paginasDeServicos: 0,
  lojas: [] as unknown[],
  servicos: [] as unknown[],
  /** ordem e corte pedidos ao banco na lista de lojas */
  corte: [] as unknown[],
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler: (h: (a: { data: unknown }) => unknown) => async (a: { data: unknown }) =>
        h({ data: validar(a.data) }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/client", () => {
  const consulta = (tabela: string) => {
    let depoisDe = "";
    let pedido = Infinity;
    const linhas = () => {
      if (tabela === "marketplace_shops") return estado.lojas;
      if (tabela !== "public_services") return [];
      return (estado.servicos as Servico[]).filter((s) => s.id > depoisDe);
    };
    const resposta = () => {
      const servicos = tabela === "public_services";
      if (servicos) estado.paginasDeServicos++;
      if (
        estado.falhar.has(tabela) ||
        (servicos && estado.paginasDeServicos === estado.falharNaPagina)
      ) {
        return { data: null, error: { code: "57014" } };
      }
      return { data: linhas().slice(0, Math.min(pedido, TETO_DA_API)), error: null };
    };
    const q: Record<string, unknown> = {
      then: (ok: (r: unknown) => unknown) => Promise.resolve(resposta()).then(ok),
    };
    for (const m of ["select", "in", "not", "ilike", "eq"]) q[m] = () => q;
    const anotar = (item: unknown) => tabela === "marketplace_shops" && estado.corte.push(item);
    q["order"] = (coluna: string, opcoes?: unknown) => (anotar([coluna, opcoes]), q);
    q["limit"] = (n: number) => ((pedido = n), anotar(["limit", n]), q);
    q["gt"] = (_coluna: string, id: string) => ((depoisDe = id), q);
    q["maybeSingle"] = () => {
      const r = resposta();
      return Promise.resolve({ ...r, data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data });
    };
    return q;
  };
  return { supabase: { from: consulta } };
});

vi.mock("@/lib/loja/telefone-da-vitrine.server", () => ({ telefoneDaVitrine: async () => null }));

const { getMarketplaceShopProfile, listMarketplaceShops } =
  await import("@/lib/marketplace/marketplace.functions");

describe("leitura auxiliar do marketplace", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  beforeEach(() => {
    estado.falhar.clear();
    estado.falharNaPagina = 0;
    estado.paginasDeServicos = 0;
    estado.corte.length = 0;
    estado.lojas = [LOJA];
    estado.servicos = [];
    log.mockClear();
  });

  it("tudo certo: nada no log", async () => {
    await expect(listMarketplaceShops({ data: {} })).resolves.toMatchObject({ ok: true });
    expect(log).not.toHaveBeenCalled();
  });

  it("o corte da lista é determinístico: patrocinados primeiro e desempate pelo id, sem paginar", async () => {
    await listMarketplaceShops({ data: {} });
    // sem nullsFirst: na ordem crescente o banco já deixa quem não tem posição no fim
    expect(estado.corte).toEqual([
      ["marketplace_premium", { ascending: false }],
      ["destaque_posicao", undefined],
      ["name", undefined],
      ["id", undefined],
      ["limit", expect.any(Number)],
    ]);
  });

  it("patrocinados saem na ordem do rodízio; premium sem posição depois; o resto por último", async () => {
    const loja = (slug: string, name: string, premium: boolean, posicao: number | null) => ({
      ...LOJA,
      id: slug,
      slug,
      name,
      marketplace_premium: premium,
      destaque_posicao: posicao,
    });
    // os nomes puxam para a ordem contrária: só a posição explica o resultado
    const lojas = [
      loja("comum", "Aaa", false, null),
      // dois sem posição: MAX_SAFE_INTEGER - MAX_SAFE_INTEGER tem de dar 0 e cair no desempate
      loja("antigo-b", "Bbc", true, null),
      loja("antigo-a", "Bbb", true, null),
      loja("segundo", "Ccc", true, 9),
      loja("primeiro", "Ddd", true, 8),
    ];
    const permutar = <T>(v: T[]): T[][] =>
      v.length < 2
        ? [v]
        : v.flatMap((x, i) =>
            permutar([...v.slice(0, i), ...v.slice(i + 1)]).map((p) => [x, ...p]),
          );
    // a resposta não depende da ordem em que o banco entrega as linhas
    for (const ordem of permutar(lojas)) {
      estado.lojas = ordem;
      const r = (await listMarketplaceShops({ data: {} })) as { shops: { slug: string }[] };
      expect(r.shops.map((s) => s.slug)).toEqual([
        "primeiro",
        "segundo",
        "antigo-a",
        "antigo-b",
        "comum",
      ]);
    }
  });

  it.each([
    ["marketplace_shop_stats", "avaliações da lista"],
    ["public_services", "serviços da lista"],
  ])("falha em %s: a lista sai e o log diz o quê", async (tabela, o_que) => {
    estado.falhar.add(tabela);
    await expect(listMarketplaceShops({ data: {} })).resolves.toMatchObject({ ok: true });
    expect(log).toHaveBeenCalledWith("[marketplace] leitura auxiliar falhou", {
      o_que,
      code: "57014",
    });
  });

  it.each([
    ["marketplace_shop_stats", "avaliações da loja"],
    ["public_services", "serviços da loja"],
  ])("falha em %s: a página da loja sai e o log diz o quê", async (tabela, o_que) => {
    estado.falhar.add(tabela);
    await expect(getMarketplaceShopProfile({ data: { slug: "zeta" } })).resolves.toMatchObject({
      ok: true,
    });
    expect(log).toHaveBeenCalledWith("[marketplace] leitura auxiliar falhou", {
      o_que,
      code: "57014",
    });
  });

  describe("mais serviços do que a API devolve de uma vez (200 lojas, 7 serviços cada)", () => {
    beforeEach(() => {
      const numero = (n: number) => String(n).padStart(4, "0");
      estado.lojas = Array.from({ length: 200 }, (_, n) => ({
        ...LOJA,
        id: `loja-${numero(n)}`,
        slug: `loja-${n}`,
        name: `Loja ${numero(n)}`,
      }));
      // em ordem de id, os serviços das últimas lojas ficam todos depois da milésima linha
      estado.servicos = Array.from({ length: 1400 }, (_, n) => ({
        id: `serv-${numero(n)}`,
        shop_id: `loja-${numero(Math.floor(n / 7))}`,
        category: "Manicure",
      }));
    });

    it("toda loja aparece com os serviços dela", async () => {
      const r = (await listMarketplaceShops({ data: {} })) as {
        shops: { slug: string; segments: string[] }[];
      };
      expect(r.shops).toHaveLength(200);
      expect(r.shops.filter((s) => s.segments.length === 0).map((s) => s.slug)).toEqual([]);
      const filtrada = (await listMarketplaceShops({
        data: { segmento: r.shops[0]!.segments[0]! },
      })) as { shops: unknown[] };
      expect(filtrada.shops).toHaveLength(200);
      expect(log).not.toHaveBeenCalled();
    });

    it("falha no meio: a lista sai sem segmentos e o log diz o quê", async () => {
      estado.falharNaPagina = 2;
      const r = (await listMarketplaceShops({ data: {} })) as {
        shops: { segments: string[] }[];
      };
      expect(r.shops).toHaveLength(200);
      expect(r.shops.every((s) => s.segments.length === 0)).toBe(true);
      expect(log).toHaveBeenCalledWith("[marketplace] leitura auxiliar falhou", {
        o_que: "serviços da lista",
        code: "57014",
      });
    });

    it("falha no meio com filtro por segmento é falha, não 'nenhuma loja'", async () => {
      estado.falharNaPagina = 2;
      await expect(listMarketplaceShops({ data: { segmento: "unhas" } })).resolves.toEqual({
        ok: false,
        error: "load_failed",
        shops: [],
      });
    });
  });
});

describe("o pedido que o cliente do banco envia", () => {
  it("ordenar sem nullsFirst não pede nulos primeiro: vale o padrão do banco, nulos no fim", async () => {
    let pedido = "";
    const banco = createClient("http://localhost:1", "chave-de-teste", {
      global: {
        fetch: async (url) => {
          pedido = String(url);
          return new Response("[]", { headers: { "content-type": "application/json" } });
        },
      },
    });
    await banco
      .from("marketplace_shops")
      .select("id")
      .order("marketplace_premium", { ascending: false })
      .order("destaque_posicao")
      .order("name")
      .order("id")
      .limit(200);
    expect(new URL(pedido).searchParams.get("order")).toBe(
      "marketplace_premium.desc,destaque_posicao.asc,name.asc,id.asc",
    );
  });
});
