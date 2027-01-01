import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  numerosDaPlataforma,
  type ResumoDaPlataforma,
} from "@/lib/plataforma/numeros-da-plataforma";

/* As telas de números da plataforma (R63, 20261124003592): explicação embaixo do número e aviso na falha. */
const servidor = vi.hoisted(() => ({ resumo: vi.fn(), lojas: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => ({ options: opcoes }),
  Link: ({ children }: { children: ReactNode }) => <a href="/x">{children}</a>,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: <T,>(fn: T) => fn }));
// quadro com leitura e prova próprias (caminho-ate-assinar.test.tsx)
vi.mock("@/components/platform/caminho-ate-assinar", () => ({ CaminhoAteAssinar: () => null }));
vi.mock("@/lib/plataforma/platform-ops.functions", () => ({
  platformAnalyticsOverview: servidor.resumo,
}));
vi.mock("@/lib/plataforma/platform-centers.functions", () => ({
  platformListShopsEnriched: servidor.lojas,
  platformToggleMarketplace: vi.fn(),
  platformChangeShopOwner: vi.fn(),
  platformDeleteShop: vi.fn(),
}));
vi.mock("@/lib/plataforma/platform-shops.functions", () => ({
  platformSuspendShop: vi.fn(),
  platformReactivateShop: vi.fn(),
  platformChangeShopPlan: vi.fn(),
  platformImpersonateShopOwner: vi.fn(),
}));

const RESUMO: ResumoDaPlataforma = {
  lojas: {
    total: 20,
    ativas: 12,
    em_teste: 3,
    atrasadas: 1,
    canceladas: 4,
    suspensas: 0,
    novas_30d: 2,
    novas_30d_anteriores: 1,
    testes_terminados: 10,
    testes_que_ficaram: 5,
    canceladas_30d_aprox: 0,
  },
  movimento_30d: { receitas_centavos: 1000, devolucoes_centavos: 4000 },
  ativas: [
    ["pro", "woovi", 9],
    ["pro", "manual", 2],
    ["growth", "woovi", 1],
  ].map(([plano, origem, quantidade]) => ({
    plano: plano as string,
    ciclo: "monthly",
    origem: origem as string,
    preco: null,
    vencida: false,
    quantidade: quantidade as number,
  })),
};

type Rota = { Route: { options: { component: () => ReactNode } } };
const telas = {
  "Visão geral": (await import("@/routes/_authenticated/platform.index")) as unknown as Rota,
  Analytics: (await import("@/routes/_authenticated/platform.analytics")) as unknown as Rota,
  Empresas: (await import("@/routes/_authenticated/platform.barbershops")) as unknown as Rota,
};
function abrir(tela: keyof typeof telas) {
  const Pagina = telas[tela].Route.options.component;
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Pagina />
    </QueryClientProvider>,
  );
}
const cartao = (rotulo: string) => screen.getByText(rotulo).parentElement!.textContent;

beforeEach(() => {
  servidor.resumo.mockReset().mockResolvedValue(numerosDaPlataforma(RESUMO));
  servidor.lojas.mockReset().mockResolvedValue({ items: [] });
});
afterEach(cleanup);

describe("o que cada número explica", () => {
  it("Visão geral: a regra, o que ficou de fora e o que foi liberado", async () => {
    abrir("Visão geral");
    await waitFor(() =>
      expect(cartao("Estabelecimentos ativos")).toMatch(/^Estabelecimentos ativos12/),
    );
    expect(cartao("Estabelecimentos ativos")).toContain("2 liberados sem cobrança");
    expect(cartao("Receita mensal")).toMatch(/989,10.*1 sem preço reconhecido$/);
    expect(cartao("Cancelamentos em 30 dias")).toMatch(/0,0%.*Aproximado/);
  });

  it("todos os números: vendas negativas explicadas e nenhum valor estimado", async () => {
    abrir("Analytics");
    await screen.findByText("Devoluções de vendas antigas entraram neste período.");
    expect(cartao("Vendas em 30 dias")).toMatch(/-R\$\s?30,00/);
    expect(cartao("Vendas em 30 dias")).toContain("horário de Brasília");
    expect(document.body.textContent).not.toContain("LTV");
  });

  it("plataforma vazia: diz que não há estabelecimentos e mostra sem dados", async () => {
    servidor.resumo.mockResolvedValue(
      numerosDaPlataforma({
        lojas: {
          total: 0,
          ativas: 0,
          em_teste: 0,
          atrasadas: 0,
          canceladas: 0,
          suspensas: 0,
          novas_30d: 0,
          novas_30d_anteriores: 0,
          testes_terminados: 0,
          testes_que_ficaram: 0,
          canceladas_30d_aprox: 0,
        },
        movimento_30d: { receitas_centavos: 0, devolucoes_centavos: 0 },
        ativas: [],
      }),
    );
    abrir("Analytics");
    await screen.findByText("Ainda não há estabelecimentos.");
    expect(cartao("Teste que virou assinatura")).toContain("sem dados");
  });

  it("Estabelecimentos: a lista pagina e o filtro volta à primeira página", async () => {
    servidor.lojas.mockResolvedValue({ items: [], total: 120, por_pagina: 50 });
    abrir("Empresas");
    await screen.findByText("Página 1 de 3");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await waitFor(() =>
      expect(servidor.lojas).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ page: 2 }),
      }),
    );
    fireEvent.change(screen.getByPlaceholderText("Cidade"), { target: { value: "Brasília" } });
    await waitFor(() =>
      expect(servidor.lojas).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ page: 1, city: "Brasília" }),
      }),
    );
  });
});

describe("leitura que falha avisa e deixa tentar de novo", () => {
  it.each([
    ["Visão geral", servidor.resumo],
    ["Analytics", servidor.resumo],
    ["Empresas", servidor.lojas],
  ] as const)("%s", async (tela, leitura) => {
    leitura.mockRejectedValueOnce(new Error("banco caiu"));
    abrir(tela);
    await screen.findByRole("alert");
    // nem zero nem lista vazia no lugar do erro
    expect(document.body.textContent).not.toMatch(/R\$|Nenhum estabelecimento|0 estabelecimentos/);
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(leitura).toHaveBeenCalledTimes(2);
  });
});
