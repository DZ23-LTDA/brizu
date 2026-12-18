import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  // próximas cargas de comissões que o banco recusa
  comissoesComErro: 0,
  // carga de um profissional qualquer segurada até o teste soltar
  segurarPro: null as string | null,
  pendentes: [] as Array<() => void>,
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
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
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
          if (mocks.comissoesComErro > 0) {
            mocks.comissoesComErro -= 1;
            return Promise.resolve({ data: null, error: { message: "permission denied" } });
          }
          if (mocks.segurarPro === pro) {
            return new Promise((ok) => {
              mocks.pendentes.push(() => ok(resposta()));
            });
          }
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
  it("consulta recusada: totais '—' e 'Tentar de novo', nunca R$ 0,00 inventado", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.resolvidaSemObjeto = null;
    mocks.precisaEscolher = false;
    mocks.carregandoLoja = false;
    mocks.segurarB = false;
    mocks.comissoesComErro = 1;
    const Tela = mocks.componente!;
    render(<Tela />);
    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toMatch(/não foi possível carregar as suas comissões/i);
    expect(screen.queryByText(/0,00/)).toBeNull();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(4);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    });
    await waitFor(() => expect(screen.getAllByText(/111,00/).length).toBeGreaterThan(0));
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("voltando à loja já vista, os totais antigos não reaparecem enquanto a carga nova está em voo", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.resolvidaSemObjeto = null;
    mocks.precisaEscolher = false;
    mocks.carregandoLoja = false;
    mocks.segurarB = false;
    const Tela = mocks.componente!;
    const r = render(<Tela />);
    await waitFor(() => expect(screen.getAllByText(/111,00/).length).toBeGreaterThan(0));

    // B falha: os dados guardados continuam sendo os da A
    mocks.comissoesComErro = 1;
    mocks.shop = { id: "shop-b" };
    r.rerender(<Tela />);
    await screen.findByRole("alert");

    // de volta à A, com a carga segurada: nada de R$ 111,00 velho como se fosse atual
    mocks.segurarPro = "pro-a";
    mocks.shop = { id: "shop-a" };
    r.rerender(<Tela />);
    await waitFor(() => expect(mocks.pendentes.length).toBe(1));
    expect(screen.queryAllByText(/111,00/)).toHaveLength(0);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByText("…").length).toBeGreaterThanOrEqual(4);

    await act(async () => {
      for (const solta of mocks.pendentes) solta();
    });
    await waitFor(() => expect(screen.getAllByText(/111,00/).length).toBeGreaterThan(0));
    mocks.segurarPro = null;
    mocks.pendentes = [];
  });
});
