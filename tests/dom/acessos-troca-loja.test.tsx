import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  shop: { id: "shop-a" } as { id: string } | null,
  porLoja: {} as Record<string, Array<Record<string, unknown>>>,
  segurar: {} as Record<string, Promise<unknown>>,
  exclusoes: [] as Array<Record<string, unknown>>,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => vi.fn(async () => []) }));
vi.mock("@/lib/loja/shop-access.functions", () => ({
  inviteShopMember: vi.fn(),
  convitesDaEquipe: vi.fn(),
  cancelarConvite: vi.fn(),
}));
vi.mock("@/components/admin/historico-da-equipe", () => ({ HistoricoDaEquipe: () => null }));
vi.mock("@/lib/loja/membros-da-loja.functions", () => ({ contatosDosMembros: vi.fn() }));
vi.mock("@/hooks/use-active-shop", () => ({ useActiveShop: () => ({ shop: mocks.shop }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      let loja = "";
      const filtros: Record<string, unknown> = {};
      const consulta = {
        select: () => consulta,
        in: () => Promise.resolve({ data: [], error: null }),
        eq: (coluna: string, valor: string) => {
          filtros[coluna] = valor;
          if (coluna === "shop_id") loja = valor;
          return consulta;
        },
        order: () =>
          mocks.segurar[loja] ?? Promise.resolve({ data: mocks.porLoja[loja] ?? [], error: null }),
        delete: () => {
          const exclusao = {
            eq: (coluna: string, valor: string) => {
              filtros[coluna] = valor;
              return exclusao;
            },
            select: () => exclusao,
            then: (ok: (v: unknown) => unknown) => {
              mocks.exclusoes.push({ tabela, ...filtros });
              return Promise.resolve({ data: [{ id: filtros.id }], error: null }).then(ok);
            },
          };
          return exclusao;
        },
      };
      return consulta;
    },
  },
}));

await import("@/routes/_authenticated/admin/acessos");

const membro = (id: string, loja: string) => ({
  id,
  user_id: `${id}-u`,
  role: "reception",
  created_at: "2026-12-01T12:00:00Z",
  shop_id: loja,
});

describe("Acessos na troca de loja", () => {
  beforeEach(() => {
    mocks.shop = { id: "shop-a" };
    mocks.porLoja = { "shop-a": [membro("m-a", "shop-a")], "shop-b": [] };
    mocks.segurar = {};
    mocks.exclusoes = [];
  });

  it("os acessos da A somem assim que a loja muda, antes de a B responder", async () => {
    mocks.segurar = { "shop-b": new Promise(() => {}) };
    const Tela = mocks.componente!;
    const { rerender } = render(<Tela />);
    expect(await screen.findAllByRole("button", { name: /remover/i })).toHaveLength(1);
    mocks.shop = { id: "shop-b" };
    rerender(<Tela />);
    expect(screen.queryByRole("button", { name: /remover/i })).not.toBeInTheDocument();
  });

  it("remover um acesso filtra também pela loja atual", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /remover/i }));
    // a pergunta do ConfirmarAcao (no lugar do confirm() do navegador)
    fireEvent.click(await screen.findByRole("button", { name: "Remover acesso" }));
    await waitFor(() => expect(mocks.exclusoes).toHaveLength(1));
    expect(mocks.exclusoes[0]).toMatchObject({
      tabela: "shop_members",
      id: "m-a",
      shop_id: "shop-a",
    });
  });
});
