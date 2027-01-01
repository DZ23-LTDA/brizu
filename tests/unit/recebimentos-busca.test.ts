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

const { listCustomerReceipts } = await import("@/lib/financeiro/receivables.functions");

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
type Leituras = {
  comandas: number;
  limites: number[];
  rpcs: Array<{ nome: string; args: unknown }>;
};
type Opcoes = {
  /** resposta de brizu_dona_da_loja (padrão: é a dona) */
  dona?: boolean | null;
  /** a RPC de autorização falha (queda do banco, não "não é a dona") */
  rpcFalha?: boolean;
  /** a RPC dos indicadores falha */
  indicadoresFalham?: boolean;
  /** a RPC dos indicadores não devolve linha */
  indicadoresVazios?: boolean;
  /** a RPC da lista falha: queda técnica ou 42501 (deixou de ser a dona) */
  listaFalha?: "tecnica" | "dona";
  /** shops.timezone (padrão: Brasília); null = o relógio da loja não foi lido */
  fuso?: string | null;
};
type ArgsKpis = { _shop_id: string; _hoje: string; _semana: string; _mes: string; _ate: string };
type ArgsLista = {
  _shop_id: string;
  _desde: string;
  _cursor_aberta: string | null;
  _cursor_id: string | null;
  _limite: number;
};

/**
 * Banco de mentira. Lista: a RPC brizu_financeiro_recebimentos_lista, em
 * ordem (opened_at, id) decrescente a partir do cursor. Indicadores: a RPC
 * brizu_financeiro_recebimentos_kpis, que soma como o banco (só fechadas, de
 * cada início até _ate) e devolve uma comanda fechada sem data, se houver.
 */
function contexto(linhas: Linha[], leituras: Leituras, opcoes: Opcoes = {}) {
  const ordenadas = [...linhas].sort((a, b) =>
    chave(a) < chave(b) ? 1 : chave(a) > chave(b) ? -1 : 0,
  );
  return {
    userId: "dona",
    supabase: {
      rpc: (nome: string, args: unknown) => {
        leituras.rpcs.push({ nome, args });
        if (nome === "brizu_dona_da_loja") {
          if (opcoes.rpcFalha)
            return Promise.resolve({ data: null, error: { message: "conexão caiu" } });
          return Promise.resolve({
            data: opcoes.dona === undefined ? true : opcoes.dona,
            error: null,
          });
        }
        if (nome === "brizu_financeiro_recebimentos_kpis") {
          if (opcoes.indicadoresFalham)
            return Promise.resolve({ data: null, error: { message: "soma falhou" } });
          if (opcoes.indicadoresVazios) return Promise.resolve({ data: [], error: null });
          const a = args as ArgsKpis;
          const ate = Date.parse(a._ate);
          const soma = (desde: string) =>
            linhas
              .filter(
                (c) =>
                  c.status === "closed" &&
                  c.closed_at !== null &&
                  Date.parse(c.closed_at) >= Date.parse(desde) &&
                  Date.parse(c.closed_at) < ate,
              )
              .reduce((s, c) => s + c.total_cents, 0);
          const semData = linhas.find((c) => c.status === "closed" && !c.closed_at);
          return Promise.resolve({
            data: [
              {
                hoje_cents: soma(a._hoje),
                semana_cents: soma(a._semana),
                mes_cents: soma(a._mes),
                fechada_sem_data: semData?.id ?? null,
              },
            ],
            error: null,
          });
        }
        if (nome === "brizu_financeiro_recebimentos_lista") {
          // a lista vem da RPC só da dona (R24 B): ordem (opened_at, id)
          // decrescente a partir do cursor, como o banco
          const a = args as ArgsLista;
          leituras.comandas += 1;
          leituras.limites.push(a._limite);
          if (opcoes.listaFalha === "tecnica")
            return Promise.resolve({
              data: null,
              error: { code: "57014", message: "canceling statement due to statement timeout" },
            });
          if (opcoes.listaFalha === "dona")
            return Promise.resolve({
              data: null,
              error: { code: "42501", message: "financeiro: restrito ao dono da loja" },
            });
          if ((a._cursor_aberta === null) !== (a._cursor_id === null))
            throw new Error("cursor pela metade");
          const cursor = a._cursor_aberta === null ? null : `${a._cursor_aberta}|${a._cursor_id}`;
          const inicio = cursor ? ordenadas.findIndex((c) => chave(c) < cursor) : 0;
          const pagina = inicio < 0 ? [] : ordenadas.slice(inicio, inicio + a._limite);
          return Promise.resolve({
            data: pagina.map(({ clients, ...c }) => ({ ...c, cliente: clients?.name ?? null })),
            error: null,
          });
        }
        throw new Error(`rpc inesperada: ${nome}`);
      },
      // só o relógio da loja é lido direto: a lista e os indicadores vêm de RPCs
      from: (tabela: string) => {
        if (tabela === "shops") {
          const fuso = opcoes.fuso === undefined ? "America/Sao_Paulo" : opcoes.fuso;
          const q = {
            select: () => q,
            eq: () => q,
            maybeSingle: () =>
              Promise.resolve({ data: fuso ? { timezone: fuso } : null, error: null }),
          };
          return q;
        }
        throw new Error(`leitura direta de ${tabela}`);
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
const novasLeituras = (): Leituras => ({ comandas: 0, limites: [], rpcs: [] });
const chamar = (search: string | undefined, linhas: Linha[], leituras: Leituras, opcoes: Opcoes) =>
  (
    listCustomerReceipts as unknown as (a: {
      data: { shopId: string; search?: string };
      context: unknown;
    }) => Promise<Resultado>
  )({ data: { shopId: LOJA, search }, context: contexto(linhas, leituras, opcoes) });
const listar = (search: string | undefined, linhas: Linha[] = COMANDAS, opcoes: Opcoes = {}) => {
  const leituras = novasLeituras();
  return chamar(search, linhas, leituras, opcoes).then((r) => ({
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

describe("autorização de recebimentos (PLANO-BRIZU 2.3j e 2.3k)", () => {
  it("pergunta ao banco se é a dona desta loja ANTES de qualquer leitura", async () => {
    const r = await listar(undefined);
    expect(r.leituras.rpcs[0]).toEqual({
      nome: "brizu_dona_da_loja",
      args: { _shop_id: LOJA, _user_id: "dona" },
    });
    expect(r.leituras.rpcs.map((c) => c.nome)).toEqual([
      "brizu_dona_da_loja",
      "brizu_financeiro_recebimentos_lista",
      "brizu_financeiro_recebimentos_kpis",
    ]);
  });

  it("a lista vem da RPC só da dona, da janela de 90 dias, sem cursor na 1ª página (R24 B)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-03T15:00:00Z"));
    try {
      const r = await listar(undefined);
      expect(r.leituras.rpcs.find((c) => c.nome === "brizu_financeiro_recebimentos_lista")).toEqual(
        {
          nome: "brizu_financeiro_recebimentos_lista",
          args: {
            _shop_id: LOJA,
            // 90 dias antes de 3/12, 00:00 no relógio da loja
            _desde: "2026-09-04T03:00:00.000Z",
            _cursor_aberta: null,
            _cursor_id: null,
            _limite: 101,
          },
        },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("a busca pagina pelo cursor (opened_at, id) da última linha lida", async () => {
    const r = await listar(
      "dinheiro",
      muitas(1500, (i) => (i === 0 ? "cash" : "pix")),
    );
    const paginas = r.leituras.rpcs
      .filter((c) => c.nome === "brizu_financeiro_recebimentos_lista")
      .map((c) => c.args as ArgsLista);
    expect(paginas[0]).toMatchObject({ _cursor_aberta: null, _cursor_id: null, _limite: 1000 });
    // a 2ª página começa depois da 1000ª mais recente (c000500)
    expect(paginas[1]).toMatchObject({
      _cursor_aberta: new Date(Date.UTC(2026, 11, 1) + 500 * 60_000).toISOString(),
      _cursor_id: "c000500",
    });
  });

  it("a RPC da lista falha: sobe uma frase, sem o erro do banco (nunca lista vazia em silêncio)", async () => {
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const leituras = novasLeituras();
      const falha = await chamar(undefined, COMANDAS, leituras, { listaFalha: "tecnica" }).then(
        () => null,
        (e: unknown) => e as Error,
      );
      expect(falha?.message).toBe(
        "Não foi possível carregar os recebimentos agora. Tente de novo.",
      );
      expect(falha?.message).not.toMatch(/statement|timeout|57014/);
      // o motivo técnico fica no log do servidor
      expect(erro).toHaveBeenCalledWith(
        "[recebimentos] lista falhou",
        expect.objectContaining({ codigo: "57014" }),
      );
    } finally {
      erro.mockRestore();
    }
  });

  it("deixou de ser a dona entre a checagem e a página (42501): recusa como restrito", async () => {
    const leituras = novasLeituras();
    await expect(chamar(undefined, COMANDAS, leituras, { listaFalha: "dona" })).rejects.toThrow(
      "forbidden: financeiro é restrito ao dono da loja",
    );
  });

  it.each([
    ["membro que não é a dona (recepção, profissional)", { dona: false }],
    ["resposta nula", { dona: null }],
  ] as Array<[string, Opcoes]>)("%s: recusa e não lê nada", async (_caso, opcoes) => {
    const leituras = novasLeituras();
    await expect(chamar(undefined, COMANDAS, leituras, opcoes)).rejects.toThrow(/restrito ao dono/);
    expect(leituras.comandas).toBe(0);
    expect(leituras.rpcs.map((c) => c.nome)).toEqual(["brizu_dona_da_loja"]);
  });

  it("checagem que FALHA (queda do banco): erro técnico com log, nunca 'restrito ao dono'", async () => {
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    const leituras = novasLeituras();
    const resultado = chamar(undefined, COMANDAS, leituras, { rpcFalha: true });
    await expect(resultado).rejects.toThrow(/Não foi possível conferir o acesso ao financeiro/);
    await expect(resultado).rejects.not.toThrow(/restrito/);
    expect(leituras.comandas).toBe(0);
    expect(leituras.rpcs.map((c) => c.nome)).toEqual(["brizu_dona_da_loja"]);
    expect(erro).toHaveBeenCalledWith(
      "[recebimentos] checagem da dona falhou",
      expect.objectContaining({ shop_id: LOJA, motivo: "conexão caiu" }),
    );
    erro.mockRestore();
  });
});

describe("indicadores de recebimentos (PLANO-BRIZU 2.3j e 2.3k)", () => {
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

  it("somados no banco, com os instantes do relógio da loja, até 00:00 de amanhã", async () => {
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
    expect(r.leituras.rpcs.find((c) => c.nome === "brizu_financeiro_recebimentos_kpis")).toEqual({
      nome: "brizu_financeiro_recebimentos_kpis",
      args: {
        _shop_id: LOJA,
        _hoje: "2026-12-03T03:00:00.000Z",
        _semana: "2026-11-27T03:00:00.000Z",
        _mes: "2026-12-01T03:00:00.000Z",
        _ate: "2026-12-04T03:00:00.000Z",
      },
    });
    expect(r.kpis).toEqual({ todayCents: 100, weekCents: 700, monthCents: 300 });
  });

  it("loja de Manaus: os períodos começam à meia-noite de lá", async () => {
    // 03:30 UTC de 03/12: 23:30 de 02/12 em Manaus, 00:30 de 03/12 em Brasília
    vi.setSystemTime(new Date("2026-12-03T03:30:00Z"));
    const r = await listar(undefined, [], { fuso: "America/Manaus" });
    expect(
      r.leituras.rpcs.find((c) => c.nome === "brizu_financeiro_recebimentos_kpis")?.args,
    ).toEqual({
      _shop_id: LOJA,
      _hoje: "2026-12-02T04:00:00.000Z",
      _semana: "2026-11-26T04:00:00.000Z",
      _mes: "2026-12-01T04:00:00.000Z",
      _ate: "2026-12-03T04:00:00.000Z",
    });
  });

  it("sem ler o relógio da loja, não adivinha o dia: pede para tentar de novo", async () => {
    await expect(listar(undefined, [], { fuso: null })).rejects.toThrow("Tente de novo.");
  });

  it("valores grandes chegam como número", async () => {
    const r = await listar(
      undefined,
      Array.from({ length: 2500 }, (_, i) => comanda(`h${i}`, 100, "2026-12-03T10:00:00Z")),
    );
    expect(r.kpis).toEqual({ todayCents: 250_000, weekCents: 250_000, monthCents: 250_000 });
  });

  it("comanda fechada SEM data de fechamento: indicadores nulos, com o id no log", async () => {
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await listar(undefined, [
      comanda("a", 100, "2026-12-03T10:00:00Z"),
      comanda("x", 5000, null), // fechada, closed_at nulo: a soma não a incluiria
    ]);
    expect(r.kpis).toBeNull();
    expect(r.ids).toEqual(["a", "x"]);
    expect(erro).toHaveBeenCalledWith(
      "[recebimentos] indicadores indisponíveis",
      expect.objectContaining({ motivo: "comanda fechada sem data de fechamento (id x)" }),
    );
    erro.mockRestore();
  });

  it("soma que falha: indicadores nulos, lista vem assim mesmo", async () => {
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await listar(undefined, COMANDAS, { indicadoresFalham: true });
    expect(r.kpis).toBeNull();
    expect(r.ids).toEqual(["3", "2", "1"]);
    expect(erro).toHaveBeenCalledWith(
      "[recebimentos] indicadores indisponíveis",
      expect.objectContaining({ motivo: "soma falhou" }),
    );
    erro.mockRestore();
  });

  it("soma sem linha: indicadores nulos, nunca zeros", async () => {
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await listar(undefined, COMANDAS, { indicadoresVazios: true });
    expect(r.kpis).toBeNull();
    erro.mockRestore();
  });
});
