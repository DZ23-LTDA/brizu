import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Relatórios: uma leitura que falha não pode virar zero (R$ 0,00 de receita, 0 clientes)
// como se fosse verdade. A tela diz que não carregou e oferece repetir. As datas do
// período saem no formato brasileiro, nunca "2026-12-01".

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  falhar: new Set<string>(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: "loja-a" }, shopId: "loja-a", loading: false }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      const resposta = () =>
        mocks.falhar.has(tabela)
          ? { data: null, error: { message: "caiu" } }
          : {
              data:
                tabela === "appointments"
                  ? [
                      {
                        id: "ag-1",
                        status: "completed",
                        price: 80,
                        starts_at: "2026-12-05T13:00:00.000Z",
                        professional_id: "p-1",
                        service_id: "s-1",
                        client_id: "c-1",
                      },
                    ]
                  : [],
              error: null,
            };
      const q = {
        select: () => q,
        eq: () => q,
        gte: () => q,
        lte: () => q,
        then: (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) =>
          Promise.resolve(resposta()).then(ok, erro),
      };
      return q;
    },
  },
}));

await import("@/routes/_authenticated/admin/relatorios");

function abrir() {
  const Tela = mocks.componente!;
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <Tela />
    </QueryClientProvider>,
  );
  return cliente;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T15:00:00.000Z"));
  mocks.falhar = new Set();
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
    mocks.falhar.add("finance_entries");
    abrir();
    const aviso = await screen.findByRole("alert");
    expect(aviso.textContent).toMatch(/Não foi possível carregar os relatórios/);
    expect(screen.queryByText("Agendamentos")).toBeNull();
    expect(screen.queryByText(/R\$ 0,00/)).toBeNull();
    mocks.falhar.clear();
    await act(async () => {
      fireEvent.click(within(aviso).getByRole("button", { name: "Tentar de novo" }));
    });
    expect(await screen.findByText("Agendamentos")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("releitura que falha mantém o relatório carregado e avisa que pode estar desatualizado", async () => {
    const cliente = abrir();
    expect(await screen.findByText("Agendamentos")).toBeTruthy();
    mocks.falhar.add("finance_entries");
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

  it("a lista de clientes que falha não vira 0 clientes", async () => {
    mocks.falhar.add("clients");
    abrir();
    expect((await screen.findByRole("alert")).textContent).toMatch(/Não foi possível carregar/);
    expect(screen.queryByText("Agendamentos")).toBeNull();
  });
});
