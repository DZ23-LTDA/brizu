import { describe, expect, it, vi } from "vitest";

/*
 * Busca de Recebimentos (PLANO-BRIZU 2.3d): a tela mostra "Dinheiro", mas a
 * busca só comparava o código gravado ("cash"); "dinheiro" e "credito" (sem
 * acento) não achavam nada.
 */
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));

const { listCustomerReceipts } = await import("@/lib/receivables.functions");

const LOJA = "00000000-0000-4000-8000-000000000001";
const COMANDAS = [
  {
    id: "1",
    status: "closed",
    total_cents: 100,
    payment_method: "cash",
    opened_at: "2026-12-08T10:00:00Z",
    closed_at: "2026-12-08T10:30:00Z",
    clients: { name: "Ana" },
  },
  {
    id: "2",
    status: "closed",
    total_cents: 200,
    payment_method: "credit",
    opened_at: "2026-12-08T11:00:00Z",
    closed_at: "2026-12-08T11:30:00Z",
    clients: { name: "Bruno" },
  },
  {
    id: "3",
    status: "closed",
    total_cents: 300,
    payment_method: "pix",
    opened_at: "2026-12-08T12:00:00Z",
    closed_at: "2026-12-08T12:30:00Z",
    clients: { name: "Débora" },
  },
];

type Linha = (typeof COMANDAS)[number];
// chave da ordem (opened_at, id) decrescente, como o banco
const chave = (c: { opened_at: string; id: string }) => `${c.opened_at}|${c.id}`;

/** Banco de mentira: devolve as linhas em ordem decrescente, a partir do cursor. */
function contexto(linhas: Linha[], leituras: { comandas: number; limites: number[] }) {
  const ordenadas = [...linhas].sort((a, b) =>
    chave(a) < chave(b) ? 1 : chave(a) > chave(b) ? -1 : 0,
  );
  return {
    userId: "dona",
    supabase: {
      from: (tabela: string) => {
        const filtro: { lte?: string; cursor?: string } = {};
        const q: Record<string, unknown> = {};
        for (const m of ["select", "eq", "gte", "order"]) q[m] = () => q;
        q.lte = (_c: string, v: string) => {
          filtro.lte = v;
          return q;
        };
        // cursor exclusivo: opened_at.lt."T",and(opened_at.eq."T",id.lt.ID)
        q.or = (expr: string) => {
          const m = /^opened_at\.lt\."([^"]+)",and\(opened_at\.eq\."\1",id\.lt\."([^"]+)"\)$/.exec(
            expr,
          );
          if (!m) throw new Error(`cursor inesperado: ${expr}`);
          // o índice começa no cursor: o lte do cursor tem de vir junto e igual
          if (filtro.lte !== m[1]) throw new Error("cursor sem opened_at <= cursor");
          filtro.cursor = `${m[1]}|${m[2]}`;
          return q;
        };
        q.limit = (n: number) => {
          if (tabela === "shop_members") return q;
          leituras.comandas += 1;
          leituras.limites.push(n);
          const inicio = filtro.cursor ? ordenadas.findIndex((c) => chave(c) < filtro.cursor!) : 0;
          const data = inicio < 0 ? [] : ordenadas.slice(inicio, inicio + n);
          return Promise.resolve({ data, error: null });
        };
        q.maybeSingle = () => Promise.resolve({ data: { shop_id: LOJA }, error: null });
        return q;
      },
    },
  };
}

type Resultado = { receipts: Array<{ id: string }>; truncated: boolean };
const listar = (search: string | undefined, linhas: Linha[] = COMANDAS) => {
  const leituras = { comandas: 0, limites: [] as number[] };
  return (
    listCustomerReceipts as unknown as (a: {
      data: { shopId: string; search?: string };
      context: unknown;
    }) => Promise<Resultado>
  )({ data: { shopId: LOJA, search }, context: contexto(linhas, leituras) }).then((r) => ({
    ids: r.receipts.map((x) => x.id),
    truncated: r.truncated,
    leituras,
  }));
};
const buscar = (search?: string) => listar(search).then((r) => r.ids);

// n comandas: a mais antiga é a de índice 0; uma a cada minuto a partir de 1/12
const muitas = (n: number, metodo: (i: number) => string = () => "pix") =>
  Array.from({ length: n }, (_, i) => ({
    id: `c${String(i).padStart(6, "0")}`,
    status: "closed",
    total_cents: 100,
    payment_method: metodo(i),
    opened_at: new Date(Date.UTC(2026, 11, 1) + i * 60_000).toISOString(),
    closed_at: new Date(Date.UTC(2026, 11, 1) + i * 60_000 + 30_000).toISOString(),
    clients: { name: "Zé" },
  }));

describe("busca de recebimentos", () => {
  it.each([
    ["dinheiro", ["1"]],
    ["Dinheiro", ["1"]],
    ["cash", ["1"]],
    ["credito", ["2"]],
    ["Crédito", ["2"]],
    ["pix", ["3"]],
    ["debora", ["3"]],
    ["ana", ["1"]],
  ])("%j acha %j", async (termo, ids) => {
    expect(await buscar(termo)).toEqual(ids);
  });

  it("sem termo: todos, do mais recente para o mais antigo", async () => {
    expect(await buscar()).toEqual(["3", "2", "1"]);
  });

  it("termo que não casa: nenhum", async () => {
    expect(await buscar("boleto")).toEqual([]);
  });

  it("sem termo: só as 100 mais recentes, numa leitura, marcada como cortada", async () => {
    const r = await listar(undefined, muitas(150));
    expect(r.ids).toHaveLength(100);
    expect(r.ids[0]).toBe("c000149");
    expect(r.truncated).toBe(true);
    expect(r.leituras.comandas).toBe(1);
  });

  it("busca acha o que está depois das 100 mais recentes (PLANO-BRIZU 2.3h)", async () => {
    // só a mais antiga de 1500 foi em dinheiro
    const r = await listar(
      "dinheiro",
      muitas(1500, (i) => (i === 0 ? "cash" : "pix")),
    );
    expect(r.ids).toEqual(["c000000"]);
    expect(r.truncated).toBe(false);
    // a leitura das 101 mais recentes (KPIs) e depois páginas de 1000 por
    // cursor; a 2ª vem incompleta (500) e encerra sem leitura a mais
    expect(r.leituras.limites).toEqual([101, 1000, 1000]);
  });

  it("busca com mais achados que o limite: os 100 mais recentes, marcada como cortada", async () => {
    const r = await listar("pix", muitas(1500));
    expect(r.ids).toHaveLength(100);
    expect(r.ids[0]).toBe("c001499");
    expect(new Set(r.ids).size).toBe(100);
    expect(r.truncated).toBe(true);
    // para assim que junta mais que o limite: uma página só (mais a dos KPIs)
    expect(r.leituras.limites).toEqual([101, 1000]);
  });

  it("busca para no teto de páginas e marca a lista como cortada", async () => {
    const r = await listar("dinheiro", muitas(25_000));
    expect(r.ids).toEqual([]);
    expect(r.truncated).toBe(true);
    // a leitura dos KPIs mais as 20 páginas do teto
    expect(r.leituras.comandas).toBe(21);
  });

  it("busca que lê a janela inteira sem chegar ao teto: não cortada", async () => {
    const r = await listar("dinheiro", muitas(2000));
    expect(r.ids).toEqual([]);
    expect(r.truncated).toBe(false);
  });
});
