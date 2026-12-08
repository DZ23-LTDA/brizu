import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { instanteNaLoja } from "@/lib/shop-clock";

// Pagamentos por método:
//  - PLANO-BRIZU 2.3: o erro da consulta era descartado e a tela dizia "Total
//    recebido R$ 0,00 / Nenhuma comanda fechada"; o método aparecia cru em
//    inglês ("Cash", "Credit");
//  - PLANO-BRIZU 2.3d: o período era "T00:00:00" sem fuso (lido em UTC, ~3 h de
//    deslocamento) e a consulta única era cortada em 1000 linhas pelo PostgREST.

const mocks = vi.hoisted(() => ({
  falhar: false,
  leituras: 0,
  loja: { id: "shop-a" } as null | { id: string },
  carregandoLoja: false,
  // comandas do período; a página devolvida tem no máximo `teto` linhas
  comandas: [
    { id: "c1", total_cents: 5000, discount_cents: 0, payment_method: "cash" },
    { id: "c2", total_cents: 3000, discount_cents: 0, payment_method: "credit" },
    { id: "c3", total_cents: 1000, discount_cents: 0, payment_method: null },
  ] as Array<Record<string, unknown>>,
  teto: 1000,
  filtros: [] as Array<{
    gte?: string;
    lt?: string;
    lte?: string;
    desc?: boolean;
    ordens: string[];
  }>,
  // gancho chamado depois de cada página lida (simula comanda fechada no meio)
  aoLerPagina: null as null | (() => void),
  // gancho chamado logo depois da leitura do teto
  aoLerTeto: null as null | (() => void),
  // repete a 1ª linha de cada página no meio dela (leitura com linha dobrada)
  duplicar: false,
  // sinal de cancelamento recebido por cada leitura
  sinais: [] as unknown[],
}));

vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: mocks.loja,
    shopId: mocks.loja?.id ?? null,
    loading: mocks.carregandoLoja,
  }),
}));
// chave de ordenação (closed_at, id), como o banco
const chave = (c: Record<string, unknown>) => `${String(c.closed_at)}|${String(c.id)}`;
const ordenadas = vi.hoisted(() => ({
  de: null as unknown,
  linhas: [] as Array<{ c: Record<string, unknown>; k: string }>,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const filtro: {
        gte?: string;
        gteCursor?: string;
        lt?: string;
        lte?: string;
        desc?: boolean;
        ordens: string[];
        cursor?: string;
      } = {
        ordens: [],
      };
      mocks.filtros.push(filtro);
      const q = {
        select: () => q,
        eq: () => q,
        // 1º gte = início do período; 2º (só com cursor) = começo da página no índice
        gte: (_c: string, v: string) => {
          if (filtro.gte === undefined) filtro.gte = v;
          else filtro.gteCursor = v;
          return q;
        },
        lt: (_c: string, v: string) => {
          filtro.lt = v;
          return q;
        },
        // teto de leitura: a última comanda fechada quando a leitura começou
        lte: (_c: string, v: string) => {
          filtro.lte = v;
          return q;
        },
        // cursor exclusivo: closed_at.gt."T",and(closed_at.eq."T",id.gt."ID")
        or: (expr: string) => {
          const m = /^closed_at\.gt\."([^"]+)",and\(closed_at\.eq\."\1",id\.gt\."([^"]+)"\)$/.exec(
            expr,
          );
          if (!m) throw new Error(`cursor inesperado: ${expr}`);
          // o índice começa no cursor: o gte do cursor tem de vir junto e igual
          if (filtro.gteCursor !== m[1]) throw new Error("cursor sem closed_at >= cursor");
          filtro.cursor = `${m[1]}|${m[2]}`;
          return q;
        },
        order: (coluna: string, opcoes?: { ascending?: boolean }) => {
          filtro.ordens.push(coluna);
          if (opcoes?.ascending === false) filtro.desc = true;
          return q;
        },
        // a resposta só sai com abortSignal (toda leitura da tela passa o sinal)
        limit: (n: number) => ({
          abortSignal: (sinal: unknown) => {
            mocks.sinais.push(sinal);
            return Promise.resolve(ler(n));
          },
        }),
      };
      const ler = (n: number) => {
        mocks.leituras += 1;
        if (mocks.falhar) return { data: null, error: { message: "falhou" } };
        // ordena uma vez por lista (100 mil linhas em 101 páginas)
        if (ordenadas.de !== mocks.comandas) {
          ordenadas.de = mocks.comandas;
          ordenadas.linhas = mocks.comandas
            .map((c) => ({ c, k: chave(c) }))
            .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
        }
        if (filtro.desc) {
          // consulta do teto: só a última comanda fechada, decrescente
          const ultima = ordenadas.linhas.at(-1);
          const dados = ultima ? [{ closed_at: ultima.c.closed_at, id: ultima.c.id }] : [];
          mocks.aoLerTeto?.();
          return { data: dados, error: null };
        }
        const inicio = filtro.cursor ? ordenadas.linhas.findIndex((x) => x.k > filtro.cursor!) : 0;
        // ordem por closed_at: a primeira linha depois do teto encerra a página
        const pagina: Array<Record<string, unknown>> = [];
        for (let i = Math.max(inicio, 0); inicio >= 0 && i < ordenadas.linhas.length; i++) {
          const linha = ordenadas.linhas[i]!;
          if (filtro.lte !== undefined && String(linha.c.closed_at) > filtro.lte) break;
          if (pagina.length >= Math.min(n, mocks.teto)) break;
          pagina.push(linha.c);
        }
        if (mocks.duplicar && pagina.length > 1) pagina.splice(1, 0, pagina[0]!);
        mocks.aoLerPagina?.();
        return { data: pagina, error: null };
      };
      return q;
    },
  },
}));

const { Route } = await import("@/routes/_authenticated/admin/financeiro.cartoes");
const Pagina = Route.options.component as ComponentType;

// `retry` do cliente: a tela tem de vencer o padrão com o seu próprio retry: false
function renderizar(retry: boolean | number = false) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry } } });
  render(
    <QueryClientProvider client={cliente}>
      <Pagina />
    </QueryClientProvider>,
  );
}

const FECHADA = "2026-12-08T13:00:00.000000+00:00";
const TRES_COMANDAS = [
  { id: "c1", total_cents: 5000, discount_cents: 0, payment_method: "cash", closed_at: FECHADA },
  { id: "c2", total_cents: 3000, discount_cents: 0, payment_method: "credit", closed_at: FECHADA },
  { id: "c3", total_cents: 1000, discount_cents: 0, payment_method: null, closed_at: FECHADA },
];
// n comandas de R$ 1,00; muitas no MESMO horário (empates resolvidos pelo id)
const muitas = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `c${String(i).padStart(6, "0")}`,
    total_cents: 100,
    discount_cents: 0,
    payment_method: "pix",
    closed_at: `2026-12-${String(1 + (i % 20)).padStart(2, "0")}T13:00:00.000000+00:00`,
  }));

beforeEach(() => {
  mocks.falhar = false;
  mocks.leituras = 0;
  mocks.loja = { id: "shop-a" };
  mocks.carregandoLoja = false;
  mocks.comandas = TRES_COMANDAS;
  mocks.teto = 1000;
  mocks.filtros = [];
  mocks.aoLerPagina = null;
  mocks.duplicar = false;
  mocks.sinais = [];
  mocks.aoLerTeto = null;
});
afterEach(cleanup);

describe("Pagamentos por método", () => {
  it("leitura que falha: aviso com Tentar de novo, nunca R$ 0,00 / nenhuma comanda", async () => {
    mocks.falhar = true;
    renderizar();
    const aviso = await screen.findByText("Não foi possível carregar os pagamentos do período.");
    expect(aviso.closest("[role=alert]")).toBeTruthy();
    expect(screen.queryByText("Total recebido")).toBeNull();
    expect(screen.queryByText("Nenhuma comanda fechada no período.")).toBeNull();

    mocks.falhar = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Total recebido")).toBeTruthy();
    // 1 leitura que falhou + teto + 2 páginas (dados e a vazia que encerra)
    await waitFor(() => expect(mocks.leituras).toBe(4));
  });

  it("erro não repete o laço sozinho, mesmo com o cliente configurado para repetir", async () => {
    mocks.falhar = true;
    renderizar(3);
    expect(
      await screen.findByText("Não foi possível carregar os pagamentos do período."),
    ).toBeTruthy();
    expect(mocks.leituras).toBe(1);
  });

  it("toda leitura recebe o sinal de cancelamento", async () => {
    renderizar();
    await screen.findByText("Total recebido");
    expect(mocks.sinais.length).toBe(mocks.leituras);
    expect(mocks.sinais.every((s) => s instanceof AbortSignal)).toBe(true);
  });

  it("linha repetida na leitura conta uma vez só", async () => {
    mocks.duplicar = true;
    renderizar();
    expect(await screen.findByText("3 comandas fechadas")).toBeTruthy();
    expect(screen.getAllByText(/R\$\s*90,00/).length).toBeGreaterThan(0);
  });

  it("comanda fechada depois do começo da leitura fica para a próxima (teto do banco)", async () => {
    mocks.comandas = muitas(1500);
    let inserida = false;
    // depois da 1ª página, fecha uma comanda com horário DEPOIS do cursor: sem
    // o teto ela entraria pela metade da leitura
    mocks.aoLerPagina = () => {
      if (inserida) return;
      inserida = true;
      mocks.comandas = [
        ...mocks.comandas,
        {
          id: "z-nova",
          total_cents: 100,
          discount_cents: 0,
          payment_method: "pix",
          closed_at: "2026-12-25T00:00:00.000000+00:00",
        },
      ];
    };
    renderizar();
    expect(await screen.findByText("1500 comandas fechadas")).toBeTruthy();
    // todas as páginas param no teto lido no começo
    const paginas = mocks.filtros.filter((f) => !f.desc && f.lte !== undefined);
    expect(paginas.length).toBeGreaterThan(1);
    expect(new Set(paginas.map((f) => f.lte))).toEqual(
      new Set(["2026-12-20T13:00:00.000000+00:00"]),
    );
  });

  it("comanda fechada no MESMO instante do teto, depois dele, fica de fora (par closed_at, id)", async () => {
    // as 3 comandas fecham em FECHADA; o teto é (FECHADA, c3). Logo depois da
    // leitura do teto fecha outra no mesmo microssegundo, com id maior
    mocks.aoLerTeto = () => {
      mocks.comandas = [
        ...mocks.comandas,
        {
          id: "c9",
          total_cents: 7000,
          discount_cents: 0,
          payment_method: "pix",
          closed_at: FECHADA,
        },
      ];
    };
    renderizar();
    expect(await screen.findByText("3 comandas fechadas")).toBeTruthy();
    expect(screen.getAllByText(/R\$\s*90,00/).length).toBeGreaterThan(0);
    expect(screen.queryByText("Pix")).toBeNull();
  });

  it("período sem comanda fechada: nenhuma página é lida depois do teto vazio", async () => {
    mocks.comandas = [];
    renderizar();
    expect(await screen.findByText("Nenhuma comanda fechada no período.")).toBeTruthy();
    expect(mocks.leituras).toBe(1);
  });

  it("métodos em português, e sem método vira Não informado", async () => {
    renderizar();
    expect(await screen.findByText("Dinheiro")).toBeTruthy();
    expect(screen.getByText("Crédito")).toBeTruthy();
    expect(screen.getByText("Não informado")).toBeTruthy();
    expect(screen.queryByText(/^cash$/i)).toBeNull();
    expect(screen.queryByText(/^credit$/i)).toBeNull();
  });

  it("loja ainda carregando: não manda cadastrar empresa", () => {
    mocks.loja = null;
    mocks.carregandoLoja = true;
    renderizar();
    expect(screen.queryByText("Cadastre uma empresa primeiro.")).toBeNull();
    expect(screen.getByText("Carregando…")).toBeTruthy();
  });

  it("período no relógio da loja: de 00:00 do De até antes de 00:00 do dia seguinte ao Até", async () => {
    renderizar();
    await screen.findByText("Total recebido");
    fireEvent.change(screen.getByLabelText("De"), { target: { value: "2026-11-01" } });
    fireEvent.change(screen.getByLabelText("Até"), { target: { value: "2026-11-30" } });
    await waitFor(() =>
      expect(mocks.filtros.at(-1)?.gte).toBe(instanteNaLoja("2026-11-01", "00:00").toISOString()),
    );
    const ultimo = mocks.filtros.at(-1)!;
    expect(ultimo.lt).toBe(instanteNaLoja("2026-12-01", "00:00").toISOString());
    // ordem total para a paginação não repetir nem pular comandas
    expect(ultimo.ordens).toEqual(["closed_at", "id"]);
  });

  it("mais comandas que o corte do servidor: lê por cursor e soma todas", async () => {
    mocks.comandas = muitas(1234);
    mocks.teto = 500;
    renderizar();
    expect(await screen.findByText("1234 comandas fechadas")).toBeTruthy();
    expect(screen.getAllByText(/R\$\s*1\.234,00/).length).toBeGreaterThan(0);
  });

  it("comanda fechada no meio da leitura não duplica nem pula as outras", async () => {
    mocks.comandas = muitas(1500);
    let inserida = false;
    // depois da 1ª página, fecha uma comanda com horário ANTES do cursor (por
    // posição, isso empurraria a página seguinte e repetiria uma comanda)
    mocks.aoLerPagina = () => {
      if (inserida) return;
      inserida = true;
      mocks.comandas = [
        ...mocks.comandas,
        {
          id: "a-nova",
          total_cents: 100,
          discount_cents: 0,
          payment_method: "pix",
          closed_at: "2026-12-01T00:00:00.000000+00:00",
        },
      ];
    };
    renderizar();
    // as 1500 originais, cada uma uma vez só (a nova ficou antes do cursor)
    expect(await screen.findByText("1500 comandas fechadas")).toBeTruthy();
  });

  it("exatamente 100 páginas cheias: mostra o total (não é excesso)", async () => {
    mocks.comandas = muitas(100_000);
    renderizar();
    expect(
      await screen.findByText("100000 comandas fechadas", {}, { timeout: 20_000 }),
    ).toBeTruthy();
  }, 30_000);

  it("mais de 100 páginas: aviso de erro, nunca total incompleto", async () => {
    mocks.comandas = muitas(100_001);
    renderizar();
    expect(
      await screen.findByText(
        "Não foi possível carregar os pagamentos do período.",
        {},
        { timeout: 20_000 },
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Total recebido")).toBeNull();
  }, 30_000);

  it("período invertido: pede um período válido e não consulta", async () => {
    renderizar();
    await screen.findByText("Total recebido");
    const antes = mocks.leituras;
    // "De" depois do "Até" (o Até padrão é o fim do mês corrente)
    fireEvent.change(screen.getByLabelText("De"), { target: { value: "2999-01-01" } });
    expect(await screen.findByText(/escolha um período válido/i)).toBeTruthy();
    expect(screen.queryByText("Total recebido")).toBeNull();
    expect(mocks.leituras).toBe(antes);
  });
});
