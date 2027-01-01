import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  shop: { id: "shop-a" } as { id: string } | null,
  // respostas seguradas por loja: o teste solta na ordem que quiser
  pendentes: [] as Array<{ loja: string; soltar: () => void }>,
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.shop, loading: false }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      let loja = "";
      const q = {
        select: () => q,
        eq: (c: string, v: string) => {
          if (c === "shop_id") loja = v;
          return q;
        },
        or: () => q,
        ilike: () => q,
        limit: () =>
          new Promise((ok) => {
            const dados =
              tabela === "clients" ? [{ id: `c-${loja}`, name: `Ana ${loja}`, phone: null }] : [];
            mocks.pendentes.push({ loja, soltar: () => ok({ data: dados, error: null }) });
          }),
      };
      return q;
    },
    // 3661: a busca de cliente é no servidor (brizu_lista_de_clientes), devolvendo {fichas:[...]}.
    // Também pende por loja, para provar o cancelamento na troca (a resposta da loja anterior não aparece).
    rpc: (nome: string, args: unknown) => {
      const loja = String((args as { _shop_id?: string } | null)?._shop_id ?? "");
      return new Promise((ok) => {
        mocks.pendentes.push({
          loja,
          soltar: () =>
            ok({
              data:
                nome === "brizu_lista_de_clientes"
                  ? { fichas: [{ id: `c-${loja}`, name: `Ana ${loja}`, phone: null }] }
                  : null,
              error: null,
            }),
        });
      });
    },
  },
}));

beforeAll(() => {
  // o cmdk usa APIs que o jsdom não tem
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(cleanup);

const { CommandPalette } = await import("@/components/command-palette");

describe("Busca global na troca de loja", () => {
  it("resultado da loja A não aparece depois de trocar para a B", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.pendentes = [];
    const r = render(<CommandPalette flatNav={[]} favorites={[]} recents={[]} />);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const campo = await screen.findByPlaceholderText(/buscar módulos/i);
    fireEvent.change(campo, { target: { value: "ana" } });
    await waitFor(() => expect(mocks.pendentes.length).toBe(4));
    // a A responde: aparece a cliente da A
    await act(async () => {
      for (const p of mocks.pendentes.splice(0)) p.soltar();
    });
    expect(await screen.findByText(/ana shop-a/i)).toBeTruthy();

    // troca para a B: o resultado da A some já, antes de a B responder
    mocks.shop = { id: "shop-b" };
    r.rerender(<CommandPalette flatNav={[]} favorites={[]} recents={[]} />);
    await waitFor(() => expect(screen.queryByText(/ana shop-a/i)).toBeNull());
    await waitFor(() => expect(mocks.pendentes.length).toBe(4));
    expect(mocks.pendentes.every((p) => p.loja === "shop-b")).toBe(true);
    await act(async () => {
      for (const p of mocks.pendentes.splice(0)) p.soltar();
    });
    expect(await screen.findByText(/ana shop-b/i)).toBeTruthy();
  });
  it("resposta atrasada da A, chegando depois da troca para a B, é descartada", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.pendentes = [];
    const r = render(<CommandPalette flatNav={[]} favorites={[]} recents={[]} />);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    fireEvent.change(await screen.findByPlaceholderText(/buscar módulos/i), {
      target: { value: "ana" },
    });
    await waitFor(() => expect(mocks.pendentes.length).toBe(4));
    const daA = mocks.pendentes.splice(0);

    mocks.shop = { id: "shop-b" };
    r.rerender(<CommandPalette flatNav={[]} favorites={[]} recents={[]} />);
    await waitFor(() => expect(mocks.pendentes.length).toBe(4));
    // a A responde só agora, já com a B em vigor: nada da A aparece
    await act(async () => {
      for (const p of daA) p.soltar();
    });
    expect(screen.queryByText(/ana shop-a/i)).toBeNull();
    await act(async () => {
      for (const p of mocks.pendentes.splice(0)) p.soltar();
    });
    expect(await screen.findByText(/ana shop-b/i)).toBeTruthy();
    expect(screen.queryByText(/ana shop-a/i)).toBeNull();
  });
});
