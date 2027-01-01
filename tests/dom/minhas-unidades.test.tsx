import { cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MinhasUnidades } from "@/components/financeiro/minhas-unidades";

/** 1.231: a soma das unidades nunca aparece incompleta sem aviso, e cada unidade paga o próprio plano. */
const mocks = vi.hoisted(() => ({
  resposta: null as unknown,
  erro: null as unknown,
  pedidos: [] as unknown[],
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async (nome: string, args: unknown) => {
      mocks.pedidos.push({ nome, args });
      return { data: mocks.resposta, error: mocks.erro };
    },
  },
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "dona" } }) }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    search,
    children,
  }: {
    to: string;
    search?: { nova?: number };
    children: ReactNode;
  }) => <a href={`${to}${search?.nova ? `?nova=${search.nova}` : ""}`}>{children}</a>,
}));

const unidade = (nome: string, receitas: number, extra: object = {}) => ({
  id: nome,
  nome,
  erro: false,
  vencida: false,
  atendimentos: {
    total: 12,
    concluidos: 9,
    cancelados: 2,
    faltas: 1,
    concluidos_centavos: receitas,
  },
  livro: { receitas_centavos: receitas, despesas_centavos: 1000, devolucoes_centavos: 0 },
  clientes: { total: 40, novos: 3 },
  ...extra,
});
const resposta = (lojas: object[], faltaram = 0) => ({
  lojas,
  faltaram,
  total: {
    atendimentos: {
      total: 24,
      concluidos: 18,
      cancelados: 4,
      faltas: 2,
      concluidos_centavos: 30000,
    },
    livro: { receitas_centavos: 30000, despesas_centavos: 2000, devolucoes_centavos: 0 },
  },
});

function abrir(de = "2026-12-01", ate = "2026-12-31") {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MinhasUnidades de={de} ate={ate} />
    </QueryClientProvider>,
  );
}
const linha = async (nome: string) =>
  (await screen.findByRole("rowheader", { name: new RegExp(nome) })).closest("tr")!;

beforeEach(() => {
  mocks.pedidos.length = 0;
  mocks.erro = null;
});
afterEach(cleanup);

describe("minhas unidades", () => {
  it("mostra cada unidade, o total e marca a vencida, sem total de clientes", async () => {
    mocks.resposta = resposta([
      unidade("Centro", 10000),
      unidade("Bairro", 20000, { vencida: true }),
    ]);
    abrir();
    const centro = within(await linha("Centro"));
    // no celular a tabela rola de lado: o teclado precisa alcançar a rolagem
    expect(screen.getByRole("region", { name: "Unidades somadas" })).toHaveAttribute(
      "tabindex",
      "0",
    );
    expect(centro.getByText("R$ 100,00")).toBeTruthy();
    expect(centro.getByText("40 (3 novos)")).toBeTruthy();
    expect(within(await linha("Bairro")).getByText("plano vencido")).toBeTruthy();
    const total = within(await linha("Total"));
    expect(total.getByText("18")).toBeTruthy();
    expect(total.getByText("R$ 300,00")).toBeTruthy();
    expect(total.getByText("—")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(mocks.pedidos).toEqual([
      { nome: "brizu_resumo_das_unidades", args: { _de: "2026-12-01", _ate: "2026-12-31" } },
    ]);
  });

  it("loja que falhou: diz qual e que o total está sem ela", async () => {
    mocks.resposta = resposta(
      [unidade("Centro", 10000), { id: "x", nome: "Bairro", erro: true }],
      1,
    );
    abrir();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Não entrou na soma: Bairro. O total abaixo não a inclui.",
    );
    expect(within(await linha("Bairro")).getByText("não carregou")).toBeTruthy();
    expect(screen.getByRole("rowheader", { name: "Total sem 1 unidade" })).toBeTruthy();
  });

  it("chamada que falhou não vira zero", async () => {
    mocks.erro = { message: "caiu" };
    abrir();
    expect(await screen.findByText("Não foi possível somar as unidades.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("período maior que 366 dias: avisa e não consulta", () => {
    abrir("2025-01-01", "2026-01-02");
    expect(
      screen.getByText("Escolha um período de até 366 dias para somar as unidades."),
    ).toBeTruthy();
    expect(mocks.pedidos).toEqual([]);
  });

  it("antes de cadastrar outra, diz que cada uma paga o próprio plano", async () => {
    mocks.resposta = resposta([unidade("Centro", 10000)]);
    abrir();
    expect(await screen.findByText(/Cada unidade paga o próprio plano/)).toBeTruthy();
    const link = screen.getByRole("link", { name: "Cadastrar outra unidade" });
    expect(link.getAttribute("href")).toBe("/comecar?nova=1");
  });
});
