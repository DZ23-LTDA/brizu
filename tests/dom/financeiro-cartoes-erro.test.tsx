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
//    deslocamento);
//  - PLANO-BRIZU 2.3k: a soma sai do banco, pela RPC brizu_financeiro_pagamentos,
//    que só a dona executa (42501 para os outros); o navegador não lê mais as
//    comandas.

type Linha = { metodo: string | null; quantidade: number; liquido_cents: number };
const mocks = vi.hoisted(() => ({
  // erro devolvido pela RPC (null = sucesso)
  erro: null as null | { code?: string; message: string },
  loja: { id: "shop-a", timezone: "America/Sao_Paulo" } as null | { id: string; timezone: string },
  carregandoLoja: false,
  linhas: [] as Array<{ metodo: string | null; quantidade: number; liquido_cents: number }>,
  // quantas comandas fechadas; null = uma por linha contada
  comandas: null as number | null,
  // id de uma comanda fechada sem data (20261124002180); null = nenhuma
  semData: null as string | null,
  // resposta crua da RPC, quando o teste quer um formato fora do contrato
  bruto: undefined as unknown,
  chamadas: [] as Array<{ nome: string; args: Record<string, unknown>; sinal: unknown }>,
  tabelasLidas: [] as string[],
}));

vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: mocks.loja,
    shopId: mocks.loja?.id ?? null,
    loading: mocks.carregandoLoja,
  }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    // a tela não lê mais tabela nenhuma: tudo vem da RPC
    from: (tabela: string) => {
      mocks.tabelasLidas.push(tabela);
      throw new Error(`leitura direta de ${tabela}`);
    },
    rpc: (nome: string, args: Record<string, unknown>) => ({
      abortSignal: (sinal: unknown) => {
        mocks.chamadas.push({ nome, args, sinal });
        if (mocks.erro) return Promise.resolve({ data: null, error: mocks.erro });
        const data =
          mocks.bruto !== undefined
            ? mocks.bruto
            : {
                linhas: mocks.linhas,
                comandas: mocks.comandas ?? mocks.linhas.reduce((n, l) => n + l.quantidade, 0),
                fechada_sem_data: mocks.semData,
              };
        return Promise.resolve({ data, error: null });
      },
    }),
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

const TRES_METODOS: Linha[] = [
  { metodo: "cash", quantidade: 2, liquido_cents: 5000 },
  { metodo: "credit", quantidade: 1, liquido_cents: 3000 },
  { metodo: null, quantidade: 1, liquido_cents: 1000 },
];

beforeEach(() => {
  mocks.erro = null;
  mocks.loja = { id: "shop-a", timezone: "America/Sao_Paulo" };
  mocks.carregandoLoja = false;
  mocks.linhas = TRES_METODOS;
  mocks.semData = null;
  mocks.comandas = null;
  mocks.bruto = undefined;
  mocks.chamadas = [];
  mocks.tabelasLidas = [];
});
afterEach(cleanup);

describe("Pagamentos por método", () => {
  it("soma do banco: total, comandas e métodos em português; sem método vira Não informado", async () => {
    renderizar();
    expect(await screen.findByText("4 comandas")).toBeTruthy();
    expect(screen.getAllByText(/R\$\s*90,00/).length).toBeGreaterThan(0);
    expect(screen.getByText("Dinheiro")).toBeTruthy();
    expect(screen.getByText("Crédito")).toBeTruthy();
    expect(screen.getByText("Não informado")).toBeTruthy();
    expect(screen.queryByText(/^cash$/i)).toBeNull();
    expect(screen.queryByText(/^credit$/i)).toBeNull();
    expect(mocks.chamadas.map((c) => c.nome)).toEqual(["brizu_financeiro_pagamentos"]);
    expect(mocks.tabelasLidas).toEqual([]);
  });

  it("comanda paga em duas partes aparece nas duas formas e conta uma vez", async () => {
    mocks.linhas = [
      { metodo: "cash", quantidade: 1, liquido_cents: 3000 },
      { metodo: "online", quantidade: 1, liquido_cents: 2000 },
    ];
    mocks.comandas = 1;
    renderizar();
    expect(await screen.findByText("1 comanda")).toBeTruthy();
    expect(screen.getByText("Pago online")).toBeTruthy();
    expect(screen.getAllByText(/R\$\s*50,00/).length).toBeGreaterThan(0);
  });

  it("pacote e clube: contados à parte, no mesmo total, com o devolvido e o que fica de fora", async () => {
    mocks.bruto = {
      linhas: [
        { metodo: "pix", quantidade: 2, liquido_cents: 25000 },
        { metodo: "credit", quantidade: 1, liquido_cents: 10000 },
        { metodo: "debit", quantidade: 2, liquido_cents: 16000 },
      ],
      comandas: 1,
      pacotes: 1,
      pacotes_cents: 30000,
      clube: 2,
      clube_cents: 16000,
      devolvido_cents: 1000,
      fechada_sem_data: null,
    };
    renderizar();
    expect(await screen.findByText("1 comanda, 1 pacote e 2 mensalidades do clube")).toBeTruthy();
    expect(screen.getByText(/^R\$\s*510,00$/)).toBeTruthy();
    expect(screen.getByText("Devolvido no período: R$ 10,00")).toBeTruthy();
    expect(screen.getAllByText("2 recebimentos")).toHaveLength(2);
    expect(screen.getByText("1 recebimento")).toBeTruthy();
    expect(screen.getByText(/^Ficam de fora: atendimento concluído sem comanda/)).toBeTruthy();
  });

  it("sem devolução no período, a linha não aparece", async () => {
    renderizar();
    await screen.findByText("4 comandas");
    expect(screen.queryByText(/Devolvido no período/)).toBeNull();
  });

  it("número de pacotes ilegível é erro, nunca um total sem explicação", async () => {
    mocks.bruto = { linhas: [], comandas: 0, pacotes: "x", fechada_sem_data: null };
    renderizar();
    await screen.findByText("Não foi possível carregar os pagamentos do período.");
  });

  it("leitura que falha: aviso com Tentar de novo, nunca R$ 0,00 / nenhuma comanda", async () => {
    mocks.erro = { code: "57014", message: "canceling statement due to statement timeout" };
    renderizar();
    const aviso = await screen.findByText("Não foi possível carregar os pagamentos do período.");
    expect(aviso.closest("[role=alert]")).toBeTruthy();
    expect(screen.queryByText("Total recebido")).toBeNull();
    expect(screen.queryByText("Nenhum recebimento no período.")).toBeNull();

    mocks.erro = null;
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Total recebido")).toBeTruthy();
    await waitFor(() => expect(mocks.chamadas.length).toBe(2));
  });

  it("erro não se repete sozinho, mesmo com o cliente configurado para repetir", async () => {
    mocks.erro = { message: "falhou" };
    renderizar(3);
    expect(
      await screen.findByText("Não foi possível carregar os pagamentos do período."),
    ).toBeTruthy();
    expect(mocks.chamadas.length).toBe(1);
  });

  it("quem não é a dona (42501 do banco): diz que só a dona vê, sem Tentar de novo", async () => {
    mocks.erro = { code: "42501", message: "financeiro: restrito ao dono da loja" };
    renderizar();
    const aviso = await screen.findByText("Só a dona do estabelecimento vê os pagamentos.");
    expect(aviso.closest("[role=alert]")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
    expect(screen.queryByText("Total recebido")).toBeNull();
    expect(screen.queryByText(/R\$\s*0,00/)).toBeNull();
  });

  it("42501 sem a mensagem da RPC (EXECUTE não concedido) é falha técnica, com Tentar de novo", async () => {
    mocks.erro = {
      code: "42501",
      message: "permission denied for function brizu_financeiro_pagamentos",
    };
    renderizar();
    expect(
      await screen.findByText("Não foi possível carregar os pagamentos do período."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
    expect(screen.queryByText("Só a dona do estabelecimento vê os pagamentos.")).toBeNull();
  });

  it.each([
    ["resposta nula", null],
    ["formato antigo (lista solta)", TRES_METODOS],
    ["sem linhas", { fechada_sem_data: null }],
    ["linhas não é lista", { linhas: "x", fechada_sem_data: null }],
    [
      "número ilegível",
      { linhas: [{ metodo: "cash", quantidade: 1, liquido_cents: "abc" }], fechada_sem_data: null },
    ],
  ])("%s vira erro, nunca R$ 0,00 nem NaN", async (_caso, bruto) => {
    mocks.bruto = bruto;
    renderizar();
    expect(
      await screen.findByText("Não foi possível carregar os pagamentos do período."),
    ).toBeTruthy();
    expect(screen.queryByText(/R\$\s*0,00/)).toBeNull();
    expect(screen.queryByText(/NaN/)).toBeNull();
  });

  it.each([
    ["com comandas no período", TRES_METODOS],
    ["sem nenhuma comanda no período", []],
  ])(
    "comanda fechada sem data na loja (%s): Total indisponível, sem somar (R25)",
    async (_caso, linhas) => {
      mocks.linhas = linhas;
      mocks.semData = "comanda-sem-data";
      renderizar();
      expect(await screen.findByText("Total indisponível")).toBeTruthy();
      expect(screen.queryByText("Total recebido")).toBeNull();
      expect(screen.queryByText(/R\$\s*\d/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
    },
  );

  it("a leitura recebe o sinal de cancelamento", async () => {
    renderizar();
    await screen.findByText("Total recebido");
    expect(mocks.chamadas.every((c) => c.sinal instanceof AbortSignal)).toBe(true);
  });

  it("período sem comanda fechada: nenhuma comanda, R$ 0,00 só porque o banco somou zero", async () => {
    mocks.linhas = [];
    renderizar();
    expect(await screen.findByText("Nenhum recebimento no período.")).toBeTruthy();
    expect(screen.getByText("0 comandas")).toBeTruthy();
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
      expect(mocks.chamadas.at(-1)?.args).toEqual({
        _shop_id: "shop-a",
        _inicio: instanteNaLoja("2026-11-01", "00:00", "America/Sao_Paulo").toISOString(),
        _fim: instanteNaLoja("2026-12-01", "00:00", "America/Sao_Paulo").toISOString(),
      }),
    );
  });

  it("período invertido: pede um período válido e não consulta", async () => {
    renderizar();
    await screen.findByText("Total recebido");
    const antes = mocks.chamadas.length;
    // "De" depois do "Até" (o Até padrão é o fim do mês corrente)
    fireEvent.change(screen.getByLabelText("De"), { target: { value: "2999-01-01" } });
    expect(await screen.findByText(/escolha um período válido/i)).toBeTruthy();
    expect(screen.queryByText("Total recebido")).toBeNull();
    expect(mocks.chamadas.length).toBe(antes);
  });

  it("período de mais de 1 ano: pede até 1 ano e não consulta (o banco recusaria)", async () => {
    renderizar();
    await screen.findByText("Total recebido");
    fireEvent.change(screen.getByLabelText("De"), { target: { value: "2026-01-01" } });
    // 1/1/2026 a 2/1/2027: 367 dias
    fireEvent.change(screen.getByLabelText("Até"), { target: { value: "2027-01-02" } });
    expect(await screen.findByText("Escolha um período de até 1 ano.")).toBeTruthy();
    // nenhuma consulta com o período longo
    const fimLongo = instanteNaLoja("2027-01-03", "00:00", "America/Sao_Paulo").toISOString();
    expect(mocks.chamadas.some((c) => c.args._fim === fimLongo)).toBe(false);
  });

  it("um ano civil inteiro cabe", async () => {
    renderizar();
    await screen.findByText("Total recebido");
    fireEvent.change(screen.getByLabelText("De"), { target: { value: "2026-01-01" } });
    fireEvent.change(screen.getByLabelText("Até"), { target: { value: "2026-12-31" } });
    await waitFor(() =>
      expect(mocks.chamadas.at(-1)?.args._fim).toBe(
        instanteNaLoja("2027-01-01", "00:00", "America/Sao_Paulo").toISOString(),
      ),
    );
    expect(screen.queryByText("Escolha um período de até 1 ano.")).toBeNull();
  });

  it("loja de Manaus: o mês e a meia-noite do período são os de lá, mesmo com a loja chegando depois", async () => {
    // 23:30 de 30/11 em Manaus; em Brasília já é 01/12
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T03:30:00Z") });
    mocks.loja = null;
    mocks.carregandoLoja = true;
    try {
      const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const tela = () => (
        <QueryClientProvider client={cliente}>
          <Pagina />
        </QueryClientProvider>
      );
      const { rerender } = render(tela());
      mocks.loja = { id: "shop-m", timezone: "America/Manaus" };
      mocks.carregandoLoja = false;
      rerender(tela());
      await waitFor(() => expect(mocks.chamadas).toHaveLength(1));
      expect(mocks.chamadas[0]!.args).toEqual({
        _shop_id: "shop-m",
        _inicio: "2026-11-01T04:00:00.000Z",
        _fim: "2026-12-01T04:00:00.000Z",
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
