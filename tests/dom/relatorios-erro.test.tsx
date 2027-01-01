import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Relatórios: uma leitura que falha não pode virar zero (R$ 0,00 de receita, 0 clientes)
// como se fosse verdade. A tela diz que não carregou e oferece repetir. As datas do
// período saem no formato brasileiro, nunca "2026-12-01".

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  falhar: false,
  loja: null as null | { id: string; timezone: string },
  pedidos: [] as Array<{ nome: string; args: unknown }>,
  livro: {} as { devolucoes_centavos?: number },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.loja, shopId: "loja-a", loading: !mocks.loja }),
}));
// a aba das unidades tem prova própria (minhas-unidades.test.tsx)
vi.mock("@/components/financeiro/minhas-unidades", () => ({ MinhasUnidades: () => null }));
// todas as abas visíveis (o jsdom não troca aba do Radix por clique)
vi.mock("@/components/ui/tabs", () => {
  const Passa = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Tabs: Passa, TabsList: Passa, TabsTrigger: Passa, TabsContent: Passa };
});
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    // uma rotina só; ler tabela daqui quebraria o teste
    rpc: (nome: string, args: unknown) => {
      mocks.pedidos.push({ nome, args });
      return Promise.resolve(
        mocks.falhar
          ? { data: null, error: { message: "caiu" } }
          : {
              data: { ...RELATORIO, livro: { ...RELATORIO.livro, ...mocks.livro } },
              error: null,
            },
      );
    },
  },
}));

// números que não saem uns dos outros por engano, maiores que as 1.000 linhas da API
const RELATORIO = {
  atendimentos: {
    total: 1600,
    concluidos: 1201,
    cancelados: 150,
    faltas: 200,
    concluidos_centavos: 9_608_000,
  },
  livro: { receitas_centavos: 11_000_000, despesas_centavos: 4_000_050 },
  servicos: [{ nome: "Corte", quantidade: 700, centavos: 5_600_000 }],
  profissionais: [{ nome: null, quantidade: 501, centavos: 4_008_000 }],
  clientes: {
    total: 2345,
    novos: 67,
    com_historico: 1500,
    voltaram: 1000,
    perdidos: 330,
    gasto_medio_centavos: 45_678,
  },
};

await import("@/routes/_authenticated/admin/relatorios");

function abrir() {
  const Tela = mocks.componente!;
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const arvore = () => (
    <QueryClientProvider client={cliente}>
      <Tela />
    </QueryClientProvider>
  );
  const { rerender } = render(arvore());
  return Object.assign(cliente, { redesenhar: () => rerender(arvore()) });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T15:00:00.000Z"));
  mocks.falhar = false;
  mocks.livro = {};
  mocks.loja = { id: "loja-a", timezone: "America/Sao_Paulo" };
  mocks.pedidos = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Relatórios", () => {
  it("o período sai no formato brasileiro", async () => {
    abrir();
    expect(await screen.findByText("Desempenho de 01/12/2026 até 31/12/2026")).toBeTruthy();
    expect(screen.queryByText(/2026-12-01/)).toBeNull();
    expect(await screen.findByText("Agendamentos")).toBeTruthy();
  });

  it("leitura que falha vira aviso com Tentar de novo, nunca zeros; tentar de novo carrega", async () => {
    mocks.falhar = true;
    abrir();
    const aviso = await screen.findByRole("alert");
    expect(aviso.textContent).toMatch(/Não foi possível carregar os relatórios/);
    expect(screen.queryByText("Agendamentos")).toBeNull();
    expect(screen.queryByText(/R\$ 0,00/)).toBeNull();
    mocks.falhar = false;
    await act(async () => {
      fireEvent.click(within(aviso).getByRole("button", { name: "Tentar de novo" }));
    });
    expect(await screen.findByText("Agendamentos")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("releitura que falha mantém o relatório carregado e avisa que pode estar desatualizado", async () => {
    const cliente = abrir();
    expect(await screen.findByText("Agendamentos")).toBeTruthy();
    mocks.falhar = true;
    await act(async () => {
      await cliente.refetchQueries();
    });
    expect((await screen.findByRole("alert")).textContent).toMatch(/podem estar desatualizados/);
    expect(screen.getByText("Agendamentos")).toBeTruthy();
  });

  it("apagar uma data do período não derruba a tela: pede as duas datas", async () => {
    abrir();
    await screen.findByText("Agendamentos");
    fireEvent.change(screen.getByLabelText("De"), { target: { value: "" } });
    expect(
      await screen.findByText("Escolha as duas datas do período para ver o relatório."),
    ).toBeTruthy();
    expect(screen.getByText(/Desempenho de … até 31\/12\/2026/)).toBeTruthy();
  });

  it("fim antes do começo: pede as datas em vez de mostrar tudo zerado", async () => {
    abrir();
    await screen.findByText("Agendamentos");
    fireEvent.change(screen.getByLabelText("Até"), { target: { value: "2026-11-30" } });
    expect(
      await screen.findByText("Escolha as duas datas do período para ver o relatório."),
    ).toBeTruthy();
    expect(screen.queryByText("Agendamentos")).toBeNull();
  });

  it("mostra as contas do banco, pedidas em dias da loja", async () => {
    abrir();
    await screen.findByText("Agendamentos");
    expect(mocks.pedidos).toEqual([
      {
        nome: "brizu_relatorio_da_loja",
        args: { _shop_id: "loja-a", _de: "2026-12-01", _ate: "2026-12-31" },
      },
    ]);
    const valor = (rotulo: RegExp) =>
      screen.getAllByText(rotulo)[0].parentElement!.lastElementChild!.textContent;
    expect(valor(/^Agendamentos$/)).toBe("1600");
    expect(valor(/^Concluídos$/)).toBe("1201");
    expect(valor(/^Cancelados$/)).toBe("150");
    expect(valor(/^No-show \(13%\)$/)).toBe("200"); // 200 de 1.600 = 12,5
    expect(valor(/^Receita serviços$/)).toBe("R$ 96.080,00");
    expect(valor(/^Ticket médio$/)).toBe("R$ 80,00");
    expect(valor(/^Gasto médio por cliente$/)).toBe("R$ 456,78");
    expect(valor(/^Resultado líquido$/)).toBe("R$ 69.999,50"); // só o livro
    expect(valor(/^Total clientes$/)).toBe("2345");
    expect(valor(/^Novos no período$/)).toBe("67");
    expect(valor(/^Ativos/)).toBe("1500");
    expect(valor(/^Retenção/)).toBe("67%");
    expect(valor(/^Clientes perdidos/)).toBe("22%");
    expect(screen.getByText("Corte")).toBeTruthy();
    expect(screen.getByText("700 atendimentos")).toBeTruthy();
    expect(screen.getByText("501 atendimentos")).toBeTruthy();
  });

  it("às 22h do dia 31 na loja, o período ainda é o mês que está acabando", async () => {
    vi.setSystemTime(new Date("2027-01-01T01:00:00.000Z"));
    abrir();
    expect(await screen.findByText("Desempenho de 01/12/2026 até 31/12/2026")).toBeTruthy();
  });

  // 03h30 UTC do dia 1º: já é janeiro em São Paulo (0h30) e em Noronha (1h30), ainda não em Manaus (23h30)
  it.each([
    // 23h30 em Manaus: em Brasília já é janeiro
    ["America/Manaus", "2027-01-01T03:30:00.000Z", "2026-12-01", "2026-12-31"],
    ["America/Sao_Paulo", "2027-01-01T03:30:00.000Z", "2027-01-01", "2027-01-31"],
    // 0h30 em Noronha: em Brasília ainda é dezembro
    ["America/Noronha", "2027-01-01T02:30:00.000Z", "2027-01-01", "2027-01-31"],
  ])("na virada do mês, abre no mês de %s", async (timezone, agora, de, ate) => {
    vi.setSystemTime(new Date(agora));
    mocks.loja = { id: "loja-a", timezone };
    abrir();
    await screen.findByText("Agendamentos");
    expect(mocks.pedidos.map((p) => p.args)).toEqual([{ _shop_id: "loja-a", _de: de, _ate: ate }]);
  });

  it("a loja que carrega depois da tela ainda decide o mês; a data escolhida não muda mais", async () => {
    vi.setSystemTime(new Date("2027-01-01T03:30:00.000Z"));
    mocks.loja = null;
    const tela = abrir();
    expect(mocks.pedidos).toEqual([]);
    mocks.loja = { id: "loja-a", timezone: "America/Manaus" };
    tela.redesenhar();
    await screen.findByText("Agendamentos");
    expect(mocks.pedidos).toHaveLength(1);
    expect(mocks.pedidos[0].args).toMatchObject({ _de: "2026-12-01", _ate: "2026-12-31" });
    fireEvent.change(screen.getByLabelText("De"), { target: { value: "2026-12-15" } });
    vi.setSystemTime(new Date("2027-01-01T04:30:00.000Z")); // agora é janeiro em Manaus
    tela.redesenhar();
    expect(await screen.findByText("Desempenho de 15/12/2026 até 31/12/2026")).toBeTruthy();
  });

  it("devolução: aparece abaixo de Receitas, sai de Despesas e entra na conta explicada", async () => {
    mocks.livro = { devolucoes_centavos: 50 };
    abrir();
    const linha = await screen.findByText("Devoluções");
    expect(linha.textContent).toBe("Devoluções − menos R$ 0,50");
    expect(linha.parentElement!.textContent).toContain("R$ 110.000,00");
    expect(within(linha).getByText("−").getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByText("R$ 40.000,00")).toBeTruthy(); // 40.000,50 com a devolução
    expect(screen.getAllByText("R$ 69.999,50")).toHaveLength(2);
    expect(screen.getByText(/simplificado/).textContent).toContain(
      "simplificado: Receitas − Devoluções − Despesas no período. A receita",
    );
  });

  it.each([{ devolucoes_centavos: 0 }, {}])(
    "sem devolução, ou com o banco ainda sem o campo (%j): a tela de antes",
    async (livro) => {
      mocks.livro = livro;
      abrir();
      expect(await screen.findByText("R$ 40.000,50")).toBeTruthy();
      expect(screen.queryByText(/Devoluções/)).toBeNull();
      expect(screen.getByText(/simplificado/).textContent).toContain(
        "simplificado: Receitas − Despesas no período selecionado. A receita",
      );
    },
  );

  it("o cartão do resultado explica por que as duas receitas podem ser diferentes", async () => {
    abrir();
    await screen.findByText("Agendamentos");
    const texto = screen.getByText(/DRE \(Demonstração do Resultado\)/).textContent;
    expect(texto).toContain(
      "A receita de serviços (R$ 96.080,00) é a soma dos preços dos atendimentos concluídos no período. " +
        "Ela pode ser diferente de Receitas, que segue o que foi cobrado, no dia em que entrou no Financeiro.",
    );
  });
});
