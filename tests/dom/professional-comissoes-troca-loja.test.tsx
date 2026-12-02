import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  shop: { id: "shop-a" } as { id: string } | null,
  precisaEscolher: false,
  carregandoLoja: false,
  segurarB: false,
  soltarB: null as null | (() => void),
  // loja já resolvida cujo objeto ainda não chegou (logo após uma troca)
  resolvidaSemObjeto: null as string | null,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: mocks.shop,
    shopId: mocks.resolvidaSemObjeto ?? mocks.shop?.id ?? null,
    loading: mocks.carregandoLoja,
    precisaEscolher: mocks.precisaEscolher,
  }),
}));
vi.mock("@/components/context-switcher", () => ({
  ContextSwitcher: () => <button type="button">trocar loja</button>,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: () =>
      Promise.resolve({
        data: [
          { id: "pro-a", shop_id: "shop-a", active: true },
          { id: "pro-b", shop_id: "shop-b", active: true },
        ],
        error: null,
      }),
    from: () => {
      let pro = "";
      const resposta = () => ({
        data: [
          {
            id: `c-${pro}`,
            amount: pro === "pro-a" ? 111 : 222,
            status: "pending",
            created_at: "2026-12-01T12:00:00Z",
            appointment_id: null,
          },
        ],
        error: null,
      });
      const q = {
        select: () => q,
        eq: (c: string, v: string) => {
          if (c === "professional_id") pro = v;
          return q;
        },
        order: () => q,
        limit: () => {
          if (mocks.segurarB && pro === "pro-b") {
            return new Promise((ok) => {
              mocks.soltarB = () => ok(resposta());
            });
          }
          return Promise.resolve(resposta());
        },
      };
      return q;
    },
  },
}));

await import("@/routes/_authenticated/professional.comissoes");

afterEach(cleanup);

describe("Comissões do profissional na troca de loja", () => {
  it("totais e histórico da A somem na troca; os da B aparecem quando chegam", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.precisaEscolher = false;
    mocks.carregandoLoja = false;
    mocks.segurarB = true;
    const Tela = mocks.componente!;
    const r = render(<Tela />);
    await waitFor(() => expect(screen.getAllByText(/111,00/).length).toBeGreaterThan(0));

    mocks.shop = { id: "shop-b" };
    r.rerender(<Tela />);
    // a B ainda não respondeu: nenhum valor da A (nem no total, nem no histórico)
    await waitFor(() => expect(screen.queryAllByText(/111,00/)).toHaveLength(0));

    await waitFor(() => expect(mocks.soltarB).not.toBeNull());
    await act(async () => mocks.soltarB!());
    await waitFor(() => expect(screen.getAllByText(/222,00/).length).toBeGreaterThan(0));
  });

  it("sem loja de profissional (e sem escolha pendente): avisa, não fica carregando", async () => {
    mocks.shop = null;
    mocks.precisaEscolher = false;
    mocks.carregandoLoja = false;
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(screen.getByRole("status").textContent).toMatch(/nenhuma loja/i);
    expect(screen.queryByText(/carregando/i)).toBeNull();
  });
  it("loja resolvida cujo objeto ainda não chegou não aparece como 'nenhuma loja'", async () => {
    mocks.shop = null;
    mocks.resolvidaSemObjeto = "shop-b";
    mocks.precisaEscolher = false;
    mocks.carregandoLoja = false;
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(screen.queryByText(/nenhuma loja/i)).toBeNull();
    // contagens e totais em "…" até chegar
    expect(screen.getAllByText("…").length).toBeGreaterThanOrEqual(4);
    mocks.resolvidaSemObjeto = null;
  });
});
