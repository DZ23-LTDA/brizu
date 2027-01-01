import { describe, expect, it } from "vitest";

import {
  SEGMENTOS,
  contarClientes,
  contarPorSegmento,
  filtroDaBusca,
  lerPaginaDeClientes,
  type Cursor,
  type FichaDaLista,
} from "@/lib/clientes/clientes-da-loja";

/**
 * 3661: a lista, a busca e a paginação acontecem no SERVIDOR (função
 * brizu_lista_de_clientes, com teto e registro); a correção da paginação por
 * cursor é provada em tests/sql/lista-de-clientes-com-teto.sql. Aqui provamos
 * só o wrapper fino do cliente: que ele chama a função com os argumentos certos,
 * devolve fichas e próximo, e junta os indicadores (da view, sem telefone) da
 * página. Os indicadores e as contagens por segmento seguem na view.
 */
type Linha = Record<string, unknown>;
const LOJA = "loja-1";

const FICHAS: FichaDaLista[] = [
  {
    id: "c1",
    name: "Ana",
    phone: "+5511900000001",
    email: null,
    loyalty_points: 0,
    cashback_balance: 0,
    total_no_shows: 0,
    created_at: "2026-01-02T00:00:00Z",
  },
  {
    id: "c2",
    name: "Bruno",
    phone: "+5511900000002",
    email: "b@x.com",
    loyalty_points: 5,
    cashback_balance: 100,
    total_no_shows: 1,
    created_at: "2026-01-01T00:00:00Z",
  },
];

/** Mock do cliente supabase: `rpc` para a lista/contagem e `from` para a view (indicadores/contagens). */
function falso(opts: {
  lista?: { fichas: FichaDaLista[]; proximo: Cursor | null; total: number } | null;
  listaErro?: boolean;
  indicadores?: Linha[];
  indicadoresErro?: boolean;
  contagens?: Record<string, number>;
}) {
  const rpcs: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const indicadoresIn: string[][] = [];
  const cliente = {
    rpc(fn: string, args: Record<string, unknown>) {
      rpcs.push({ fn, args });
      if (opts.listaErro) return Promise.resolve({ data: null, error: { message: "falhou" } });
      return Promise.resolve({
        data: opts.lista ?? { fichas: [], proximo: null, total: 0 },
        error: null,
      });
    },
    from(tabela: string) {
      const q: Record<string, unknown> = {};
      let segmento: string | null = null;
      let head = false;
      for (const m of ["select", "eq", "in", "or"]) {
        q[m] = (a?: unknown, b?: unknown) => {
          if (m === "select" && (b as { head?: boolean })?.head) head = true;
          if (m === "eq" && a === "segment") segmento = b as string;
          if (m === "in" && a === "client_id") indicadoresIn.push(b as string[]);
          return q;
        };
      }
      q.then = (ok: (r: unknown) => void) => {
        if (tabela === "client_intelligence" && head) {
          return ok({ data: null, count: opts.contagens?.[segmento ?? ""] ?? 0, error: null });
        }
        if (tabela === "client_intelligence") {
          if (opts.indicadoresErro) return ok({ data: null, error: { message: "RLS" } });
          return ok({ data: opts.indicadores ?? [], error: null });
        }
        return ok({ data: null, count: 0, error: null });
      };
      return q;
    },
  };
  return { cliente: cliente as never, rpcs, indicadoresIn };
}

describe("3661: lerPaginaDeClientes chama a função e mapeia", () => {
  it("passa shop, segmento, busca, cursor e tamanho à função, e devolve fichas e próximo", async () => {
    const proximo: Cursor = { tipo: "ficha", created_at: "2026-01-01T00:00:00Z", id: "c2" };
    const { cliente, rpcs } = falso({
      lista: { fichas: FICHAS, proximo, total: 42 },
      indicadores: [{ client_id: "c1", segment: "vip" }],
    });
    const cursor: Cursor = { tipo: "ficha", created_at: "2026-02-01T00:00:00Z", id: "c9" };
    const p = await lerPaginaDeClientes(
      { shopId: LOJA, segmento: "vip", busca: "an", cursor, tamanho: 50 },
      cliente,
    );
    const daLista = rpcs.find((r) => r.fn === "brizu_lista_de_clientes")!;
    expect(daLista.args).toMatchObject({
      _shop_id: LOJA,
      _segmento: "vip",
      _busca: "an",
      _cursor: cursor,
      _tamanho: 50,
    });
    expect(p.fichas.map((f) => f.id)).toEqual(["c1", "c2"]);
    expect(p.proximo).toEqual(proximo);
  });

  it("junta os indicadores da view só das fichas da página", async () => {
    const { cliente, indicadoresIn } = falso({
      lista: { fichas: FICHAS, proximo: null, total: 2 },
      indicadores: [
        { client_id: "c1", segment: "vip" },
        { client_id: "c2", segment: "ativo" },
      ],
    });
    const p = await lerPaginaDeClientes(
      { shopId: LOJA, segmento: null, busca: "", cursor: null },
      cliente,
    );
    expect(indicadoresIn).toHaveLength(1);
    expect(indicadoresIn[0]!.sort()).toEqual(["c1", "c2"]);
    expect(p.indicadores.map((i) => i.client_id).sort()).toEqual(["c1", "c2"]);
  });

  it("indicadores que falham não derrubam a lista: avisa indicadoresFalharam", async () => {
    const { cliente } = falso({
      lista: { fichas: FICHAS, proximo: null, total: 2 },
      indicadoresErro: true,
    });
    const p = await lerPaginaDeClientes(
      { shopId: LOJA, segmento: null, busca: "", cursor: null },
      cliente,
    );
    expect(p.fichas).toHaveLength(2);
    expect(p.indicadores).toHaveLength(0);
    expect(p.indicadoresFalharam).toBe(true);
  });

  it("erro na função vira erro, nunca uma lista vazia", async () => {
    const { cliente } = falso({ listaErro: true });
    await expect(
      lerPaginaDeClientes({ shopId: LOJA, segmento: null, busca: "", cursor: null }, cliente),
    ).rejects.toThrow(/clientes/);
  });
});

describe("3661: contagens", () => {
  it("contarClientes pede a contagem à função (tamanho 0, sem ler contato) e devolve o total", async () => {
    const { cliente, rpcs } = falso({ lista: { fichas: [], proximo: null, total: 2345 } });
    const total = await contarClientes({ shopId: LOJA, segmento: null, busca: "" }, cliente);
    expect(total).toBe(2345);
    expect(rpcs.find((r) => r.fn === "brizu_lista_de_clientes")!.args._tamanho).toBe(0);
  });

  it("contarPorSegmento conta na view, no servidor (head), para todos os segmentos", async () => {
    const { cliente } = falso({
      contagens: { vip: 1500, em_risco: 700, novo: 300, frequente: 0, dormente: 0, ativo: 0 },
    });
    const c = await contarPorSegmento(LOJA, cliente);
    expect(c.vip).toBe(1500);
    expect(c.em_risco).toBe(700);
    expect(c.novo).toBe(300);
    expect(Object.keys(c).sort()).toEqual([...SEGMENTOS].sort());
  });
});

describe("3661: filtroDaBusca (dica da tela; o servidor segue a mesma régua)", () => {
  it("busca com menos de 2 caracteres não filtra", () => {
    expect(filtroDaBusca("a")).toEqual({ tipo: "semBusca" });
    expect(filtroDaBusca("  ")).toEqual({ tipo: "semBusca" });
    expect(filtroDaBusca("an").tipo).toBe("filtro");
  });

  it("um símbolo sozinho é 'nada' (não encontra, nunca a lista inteira)", () => {
    for (const s of ["%", "(", "!", "_", '"']) expect(filtroDaBusca(s)).toEqual({ tipo: "nada" });
    expect(filtroDaBusca("a")).toEqual({ tipo: "semBusca" });
    expect(filtroDaBusca("7")).toEqual({ tipo: "semBusca" });
    expect(filtroDaBusca('"()%')).toEqual({ tipo: "nada" });
  });
});
