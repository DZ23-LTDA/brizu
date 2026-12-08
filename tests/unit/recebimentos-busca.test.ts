import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

type Linha = Omit<(typeof COMANDAS)[number], "closed_at"> & { closed_at: string | null };
// chave da ordem (opened_at, id) decrescente da lista, como o banco
const chave = (c: { opened_at: string; id: string }) => `${c.opened_at}|${c.id}`;
// chave da ordem (closed_at, id) crescente dos indicadores
const chaveFechada = (c: { closed_at: string | null; id: string }) => `${c.closed_at}|${c.id}`;
type Leituras = {
  comandas: number;
  limites: number[];
  indicadores: number;
  semData: number;
  rpcs: unknown[];
};
type Opcoes = {
  /** resposta de is_shop_primary_owner (padrão: é a dona) */
  dona?: boolean | null;
  /** a RPC de autorização falha */
  rpcFalha?: boolean;
  /** as leituras dos indicadores falham */
  indicadoresFalham?: boolean;
  /** a contagem das fechadas sem data falha */
  semDataFalha?: boolean;
  /** uma fechada sem data aparece durante a soma (só a 2ª checagem a vê) */
  semDataDepois?: boolean;
  /** a 1ª comanda da soma reaparece na 2ª página */
  reentregar?: boolean;
};

/**
 * Banco de mentira. Lista (select com clients): ordem (opened_at, id)
 * decrescente a partir do cursor. Indicadores (status closed): ordem
 * (closed_at, id) crescente, desde o 1º gte, a partir do cursor.
 */
function contexto(linhas: Linha[], leituras: Leituras, opcoes: Opcoes = {}) {
  const ordenadas = [...linhas].sort((a, b) =>
    chave(a) < chave(b) ? 1 : chave(a) > chave(b) ? -1 : 0,
  );
  const fechadas = linhas
    .filter((c) => c.status === "closed" && c.closed_at)
    .sort((a, b) =>
      chaveFechada(a) < chaveFechada(b) ? -1 : chaveFechada(a) > chaveFechada(b) ? 1 : 0,
    );
  return {
    userId: "dona",
    supabase: {
      rpc: (nome: string, args: unknown) => {
        leituras.rpcs.push({ nome, args });
        if (opcoes.rpcFalha) return Promise.resolve({ data: null, error: { message: "falhou" } });
        return Promise.resolve({
          data: opcoes.dona === undefined ? true : opcoes.dona,
          error: null,
        });
      },
      from: (tabela: string) => {
        const filtro: {
          colunas?: string;
          status?: string;
          gte: string[];
          lte?: string;
          cursor?: string;
          semData?: boolean;
          lt?: string;
        } = { gte: [] };
        const q: Record<string, unknown> = {};
        q.order = () => q;
        q.select = (colunas: string) => {
          filtro.colunas = colunas;
          return q;
        };
        q.eq = (coluna: string, v: string) => {
          if (coluna === "status") filtro.status = v;
          return q;
        };
        q.gte = (_c: string, v: string) => {
          filtro.gte.push(v);
          return q;
        };
        q.lte = (_c: string, v: string) => {
          filtro.lte = v;
          return q;
        };
        q.lt = (_c: string, v: string) => {
          filtro.lt = v;
          return q;
        };
        // existência de fechada sem closed_at (respondida no limit)
        q.is = (coluna: string, v: null) => {
          if (coluna !== "closed_at" || v !== null || filtro.status !== "closed")
            throw new Error("checagem inesperada");
          filtro.semData = true;
          return q;
        };
        q.or = (expr: string) => {
          // lista: opened_at.lt."T",and(opened_at.eq."T",id.lt."ID")
          const lista =
            /^opened_at\.lt\."([^"]+)",and\(opened_at\.eq\."\1",id\.lt\."([^"]+)"\)$/.exec(expr);
          // indicadores: closed_at.gt."T",and(closed_at.eq."T",id.gt."ID")
          const kpi =
            /^closed_at\.gt\."([^"]+)",and\(closed_at\.eq\."\1",id\.gt\."([^"]+)"\)$/.exec(expr);
          if (lista) {
            // o índice começa no cursor: o lte do cursor tem de vir junto e igual
            if (filtro.lte !== lista[1]) throw new Error("cursor sem opened_at <= cursor");
            filtro.cursor = `${lista[1]}|${lista[2]}`;
          } else if (kpi) {
            if (filtro.gte[1] !== kpi[1]) throw new Error("cursor sem closed_at >= cursor");
            filtro.cursor = `${kpi[1]}|${kpi[2]}`;
          } else throw new Error(`cursor inesperado: ${expr}`);
          return q;
        };
        q.limit = (n: number) => {
          if (tabela !== "comandas") throw new Error(`tabela inesperada: ${tabela}`);
          if (filtro.semData) {
            leituras.semData += 1;
            if (opcoes.semDataFalha)
              return Promise.resolve({ data: null, error: { message: "checagem falhou" } });
            const achadas = linhas.filter((c) => c.status === "closed" && !c.closed_at);
            // uma comanda fechada sem data que aparece DURANTE a leitura da soma
            if (opcoes.semDataDepois && leituras.semData > 1)
              achadas.push({ ...linhas[0]!, id: "tardia", closed_at: null });
            return Promise.resolve({ data: achadas.slice(0, n), error: null });
          }
          if (filtro.status === "closed") {
            // indicadores: só id, total e data
            if (filtro.colunas?.includes("clients")) throw new Error("indicadores com join");
            leituras.indicadores += 1;
            if (opcoes.indicadoresFalham)
              return Promise.resolve({ data: null, error: { message: "falhou" } });
            const desde = Date.parse(filtro.gte[0]!);
            const inicio = filtro.cursor
              ? fechadas.findIndex((c) => chaveFechada(c) > filtro.cursor!)
              : 0;
            const data =
              inicio < 0
                ? []
                : fechadas
                    .slice(inicio)
                    .filter(
                      (c) =>
                        Date.parse(c.closed_at!) >= desde &&
                        (!filtro.lt || Date.parse(c.closed_at!) < Date.parse(filtro.lt)),
                    )
                    .slice(0, n)
                    .map((c) => ({ id: c.id, total_cents: c.total_cents, closed_at: c.closed_at }));
            // a 1ª comanda reaparece no começo da 2ª página (reaberta e fechada
            // de novo durante a leitura)
            if (opcoes.reentregar && filtro.cursor && leituras.indicadores === 2 && data.length)
              data.unshift({ ...data[0]!, id: fechadas[0]!.id });
            return Promise.resolve({ data, error: null });
          }
          leituras.comandas += 1;
          leituras.limites.push(n);
          const inicio = filtro.cursor ? ordenadas.findIndex((c) => chave(c) < filtro.cursor!) : 0;
          const data = inicio < 0 ? [] : ordenadas.slice(inicio, inicio + n);
          return Promise.resolve({ data, error: null });
        };
        return q;
      },
    },
  };
}

type Resultado = {
  receipts: Array<{ id: string }>;
  truncated: boolean;
  truncatedBy: "limit" | "scan" | null;
  kpis: { todayCents: number; weekCents: number; monthCents: number } | null;
};
const listar = (search: string | undefined, linhas: Linha[] = COMANDAS, opcoes: Opcoes = {}) => {
  const leituras: Leituras = { comandas: 0, limites: [], indicadores: 0, semData: 0, rpcs: [] };
  return (
    listCustomerReceipts as unknown as (a: {
      data: { shopId: string; search?: string };
      context: unknown;
    }) => Promise<Resultado>
  )({ data: { shopId: LOJA, search }, context: contexto(linhas, leituras, opcoes) }).then((r) => ({
    ids: r.receipts.map((x) => x.id),
    truncated: r.truncated,
    truncatedBy: r.truncatedBy,
    kpis: r.kpis,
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
    expect(r.truncatedBy).toBe("limit");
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
    expect(r.truncatedBy).toBeNull();
    // páginas de 1000 por cursor até a página vazia (sem a leitura das 101
    // mais recentes, que só serve à lista sem busca)
    expect(r.leituras.limites).toEqual([1000, 1000, 1000]);
  });

  it("busca com mais achados que o limite: os 100 mais recentes, marcada como cortada", async () => {
    const r = await listar("pix", muitas(1500));
    expect(r.ids).toHaveLength(100);
    expect(r.ids[0]).toBe("c001499");
    expect(new Set(r.ids).size).toBe(100);
    expect(r.truncated).toBe(true);
    expect(r.truncatedBy).toBe("limit");
    // para assim que junta mais que o limite: uma página só
    expect(r.leituras.limites).toEqual([1000]);
  });

  it("busca para no teto de páginas e marca a lista como cortada pela varredura", async () => {
    const r = await listar("dinheiro", muitas(25_000));
    expect(r.ids).toEqual([]);
    expect(r.truncated).toBe(true);
    expect(r.truncatedBy).toBe("scan");
    expect(r.leituras.comandas).toBe(20);
  });

  it("busca que lê a janela inteira sem chegar ao teto: não cortada", async () => {
    const r = await listar("dinheiro", muitas(2000));
    expect(r.ids).toEqual([]);
    expect(r.truncated).toBe(false);
  });
});

describe("autorização de recebimentos (PLANO-BRIZU 2.3j)", () => {
  it("pergunta ao banco se é a dona desta loja", async () => {
    const r = await listar(undefined);
    expect(r.leituras.rpcs).toEqual([
      { nome: "is_shop_primary_owner", args: { _shop_id: LOJA, _user_id: "dona" } },
    ]);
  });

  it.each([
    ["membro que não é a dona (recepção, profissional)", { dona: false }],
    ["resposta nula", { dona: null }],
    ["a checagem falha", { rpcFalha: true }],
  ] as Array<[string, Opcoes]>)("%s: recusa e não lê nenhuma comanda", async (_caso, opcoes) => {
    const leituras: Leituras = { comandas: 0, limites: [], indicadores: 0, semData: 0, rpcs: [] };
    await expect(
      (
        listCustomerReceipts as unknown as (a: {
          data: { shopId: string };
          context: unknown;
        }) => Promise<unknown>
      )({ data: { shopId: LOJA }, context: contexto(COMANDAS, leituras, opcoes) }),
    ).rejects.toThrow(/restrito ao dono/);
    expect(leituras.comandas).toBe(0);
    expect(leituras.indicadores).toBe(0);
    expect(leituras.semData).toBe(0);
  });
});

describe("indicadores de recebimentos (PLANO-BRIZU 2.3j)", () => {
  // quarta, 3/12/2026, 12:00 em Brasília (15:00 UTC): a semana começa em
  // 27/11 00:00 e o mês em 1/12 00:00, no relógio da loja
  const AGORA = new Date("2026-12-03T15:00:00Z");
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AGORA);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const comanda = (id: string, total: number, closedAt: string | null, status = "closed") => ({
    id,
    status,
    total_cents: total,
    payment_method: "pix",
    opened_at: closedAt ?? "2026-12-03T09:00:00Z",
    closed_at: closedAt,
    clients: { name: "Zé" },
  });

  it("hoje, semana e mês no relógio da loja, só comandas fechadas", async () => {
    const r = await listar(undefined, [
      comanda("a", 100, "2026-12-03T10:00:00Z"), // hoje
      // 2/12 às 23:00 em Brasília: ontem na loja (no dia UTC já seria hoje)
      comanda("b", 200, "2026-12-03T02:00:00Z"),
      comanda("c", 400, "2026-11-30T12:00:00Z"), // na semana, mês anterior
      comanda("d", 800, "2026-11-20T12:00:00Z"), // fora da semana e do mês
      comanda("e", 1600, null, "open"), // aberta: não é receita
      // 4/12 00:30 em Brasília: amanhã na loja (data no futuro): fora de tudo
      comanda("f", 3200, "2026-12-04T03:30:00Z"),
    ]);
    expect(r.kpis).toEqual({ todayCents: 100, weekCents: 700, monthCents: 300 });
  });

  it("leitura dos indicadores que falha: indicadores nulos, lista vem assim mesmo", async () => {
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await listar(undefined, COMANDAS, { indicadoresFalham: true });
    expect(r.kpis).toBeNull();
    expect(r.ids).toEqual(["3", "2", "1"]);
    expect(erro).toHaveBeenCalledWith(
      "[recebimentos] indicadores indisponíveis",
      expect.objectContaining({ motivo: "falhou" }),
    );
    erro.mockRestore();
  });

  it("somam TODAS as comandas do período, não só as 101 mais recentes", async () => {
    const hoje = Array.from({ length: 2500 }, (_, i) =>
      comanda(
        `h${String(i).padStart(5, "0")}`,
        100,
        // muitos empates de horário: o cursor desempata pelo id
        new Date(Date.parse("2026-12-03T10:00:00Z") + Math.floor(i / 7) * 1000).toISOString(),
      ),
    );
    const r = await listar(undefined, hoje);
    expect(r.kpis?.todayCents).toBe(250_000);
    expect(r.kpis?.monthCents).toBe(250_000);
    // páginas de 1000 até a vazia
    expect(r.leituras.indicadores).toBe(4);
    // conferida antes e depois da soma
    expect(r.leituras.semData).toBe(2);
  });

  it("comanda que reaparece em outra página conta uma vez só", async () => {
    const hoje = Array.from({ length: 1500 }, (_, i) =>
      comanda(`r${String(i).padStart(5, "0")}`, 100, "2026-12-03T10:00:00Z"),
    );
    const r = await listar(undefined, hoje, { reentregar: true });
    expect(r.kpis?.todayCents).toBe(150_000);
  });

  it("comanda fechada SEM data de fechamento: indicadores nulos, nunca um total sem ela", async () => {
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await listar(undefined, [
      comanda("a", 100, "2026-12-03T10:00:00Z"),
      comanda("x", 5000, null), // fechada, closed_at nulo: o filtro de data a deixaria de fora
    ]);
    expect(r.kpis).toBeNull();
    expect(r.ids).toEqual(["a", "x"]);
    // nem chega a somar
    expect(r.leituras.indicadores).toBe(0);
    expect(erro).toHaveBeenCalledWith(
      "[recebimentos] indicadores indisponíveis",
      expect.objectContaining({ motivo: "comanda fechada sem data de fechamento (id x)" }),
    );
    erro.mockRestore();
  });

  it("fechada sem data que aparece DURANTE a soma: a 2ª checagem deixa os indicadores nulos", async () => {
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await listar(undefined, COMANDAS, { semDataDepois: true });
    expect(r.kpis).toBeNull();
    expect(r.ids).toEqual(["3", "2", "1"]);
    // checou antes, somou, checou de novo
    expect(r.leituras.semData).toBe(2);
    expect(r.leituras.indicadores).toBeGreaterThan(0);
    expect(erro).toHaveBeenCalledWith(
      "[recebimentos] indicadores indisponíveis",
      expect.objectContaining({ motivo: "comanda fechada sem data de fechamento (id tardia)" }),
    );
    erro.mockRestore();
  });

  it("checagem das fechadas sem data que falha: indicadores nulos, lista vem assim mesmo", async () => {
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await listar(undefined, COMANDAS, { semDataFalha: true });
    expect(r.kpis).toBeNull();
    expect(r.ids).toEqual(["3", "2", "1"]);
    expect(r.leituras.indicadores).toBe(0);
    expect(erro).toHaveBeenCalledWith(
      "[recebimentos] indicadores indisponíveis",
      expect.objectContaining({ motivo: "checagem falhou" }),
    );
    erro.mockRestore();
  });
});
