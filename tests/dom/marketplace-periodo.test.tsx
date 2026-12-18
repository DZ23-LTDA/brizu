// Marketplace da dona: o período (7, 30, 90 dias) é um grupo de botões de alternância, não um
// conjunto de abas sem painel; trocar o período refaz a leitura com a nova data de corte.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const cortes = vi.hoisted(() => [] as string[]);

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: unknown) => ({ options: opcoes }),
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: "loja" }, loading: false }),
}));
vi.mock("@/integrations/supabase/client", () => {
  const consulta = () => {
    const q: Record<string, unknown> = {
      then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok),
    };
    for (const m of ["select", "eq", "order", "limit", "range", "lte", "in"]) q[m] = () => q;
    q.gte = (_: string, valor: string) => {
      cortes.push(valor);
      return q;
    };
    return q;
  };
  return { supabase: { from: consulta, rpc: consulta } };
});

const { Route } = await import("@/routes/_authenticated/admin/marketplace");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

afterEach(cleanup);

const dias = (iso: string) => Math.round((Date.now() - Date.parse(iso)) / 86_400_000);

describe("seletor de período do marketplace", () => {
  it("é um grupo de botões com aria-pressed, sem abas no cabeçalho", async () => {
    render(<Pagina />);
    const grupo = screen.getByRole("group", { name: "Período dos indicadores" });

    expect(grupo).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "7 dias" })).toBeNull();
    expect(screen.getByRole("button", { name: "30 dias" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(cortes.length).toBeGreaterThan(0));
    expect(dias(cortes.at(-1)!)).toBe(30);

    fireEvent.click(screen.getByRole("button", { name: "7 dias" }));
    expect(screen.getByRole("button", { name: "7 dias" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(dias(cortes.at(-1)!)).toBe(7));
  });
});
