import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  shop: { id: "shop-a" } as { id: string } | null,
  precisaEscolher: false,
  // a carga da B fica segurada até o teste soltar
  segurarB: false,
  soltarB: null as null | (() => void),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: mocks.shop,
    shopId: mocks.shop?.id ?? null,
    loading: false,
    precisaEscolher: mocks.precisaEscolher,
  }),
}));
vi.mock("@/components/context-switcher", () => ({
  ContextSwitcher: () => <button type="button">trocar loja</button>,
}));
vi.mock("@/hooks/use-appointments-realtime", () => ({ useAppointmentsRealtime: () => {} }));
vi.mock("@/lib/consumption.functions", () => ({ setAppointmentStatusServer: () => {} }));

const amanha = new Date(Date.now() + 86400000);
amanha.setHours(10, 0, 0, 0);

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string) => {
      if (nome === "my_professional_records") {
        return Promise.resolve({
          data: [
            { id: "pro-a", shop_id: "shop-a", active: true },
            { id: "pro-b", shop_id: "shop-b", active: true },
          ],
          error: null,
        });
      }
      return Promise.resolve({ data: [], error: null });
    },
    from: () => {
      let pro = "";
      const resposta = () => ({
        data: [
          {
            id: `ag-${pro}`,
            starts_at: amanha.toISOString(),
            ends_at: amanha.toISOString(),
            status: "confirmed",
            price: pro === "pro-a" ? 50 : 70,
            notes: `nota da ${pro}`,
            client_id: null,
            service_id: null,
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
        gte: () => q,
        lt: () => q,
        in: () => q,
        order: () => {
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

await import("@/routes/_authenticated/professional.agenda");

afterEach(cleanup);

describe("Agenda do profissional na troca de loja", () => {
  it("a agenda da A some na troca e só a da B aparece quando chega", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.precisaEscolher = false;
    mocks.segurarB = true;
    const Tela = mocks.componente!;
    const r = render(<Tela />);
    expect(await screen.findByText(/50,00/)).toBeTruthy();

    mocks.shop = { id: "shop-b" };
    r.rerender(<Tela />);
    // a B ainda não respondeu: nada da A na tela, nem botão de concluir
    await waitFor(() => expect(screen.queryByText(/50,00/)).toBeNull());
    expect(screen.queryByRole("button", { name: /concluir atendimento/i })).toBeNull();

    await waitFor(() => expect(mocks.soltarB).not.toBeNull());
    await act(async () => mocks.soltarB!());
    expect(await screen.findByText(/70,00/)).toBeTruthy();
  });

  it("com várias lojas e nenhuma escolhida, pede a escolha e não carrega nada", async () => {
    mocks.shop = null;
    mocks.precisaEscolher = true;
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(screen.getByRole("status").textContent).toMatch(/escolha a loja/i);
    expect(screen.queryByText(/carregando/i)).toBeNull();
  });
});
