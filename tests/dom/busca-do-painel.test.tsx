import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: "shop-a" }, loading: false }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({}) } }));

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
const { abrirBuscaDoPainel } = await import("@/lib/comum/busca-do-painel");

describe("F3: busca do painel aberta por botão", () => {
  it("abrirBuscaDoPainel abre a busca", async () => {
    render(<CommandPalette flatNav={[]} favorites={[]} recents={[]} />);
    expect(screen.queryByPlaceholderText(/buscar módulos/i)).toBeNull();
    act(() => abrirBuscaDoPainel());
    expect(await screen.findByPlaceholderText(/buscar módulos/i)).toBeTruthy();
  });

  it("tocar duas vezes no botão não fecha a busca (o Ctrl+K sintético alternava)", async () => {
    render(<CommandPalette flatNav={[]} favorites={[]} recents={[]} />);
    act(() => abrirBuscaDoPainel());
    act(() => abrirBuscaDoPainel());
    await waitFor(() => expect(screen.getByPlaceholderText(/buscar módulos/i)).toBeTruthy());
  });
});
