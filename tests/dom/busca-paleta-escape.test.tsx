import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ ors: [] as string[], consultas: 0 }));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: "loja-a" }, loading: false }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      mocks.consultas++;
      const q = {
        select: () => q,
        eq: () => q,
        ilike: () => q,
        or: (f: string) => {
          mocks.ors.push(f);
          return q;
        },
        limit: () => Promise.resolve({ data: [], error: null }),
      };
      return q;
    },
  },
}));

beforeAll(() => {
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

async function buscar(texto: string) {
  mocks.ors = [];
  mocks.consultas = 0;
  render(<CommandPalette flatNav={[]} favorites={[]} recents={[]} />);
  act(() => abrirBuscaDoPainel());
  fireEvent.change(await screen.findByPlaceholderText(/buscar módulos/i), {
    target: { value: texto },
  });
}

describe("F24: a busca global não deixa o texto mexer no filtro do PostgREST", () => {
  it("vírgula, parênteses, ponto, aspas, %, _ e barra não viram condição nova", async () => {
    await buscar('ana",id.neq.0),or(name.ilike.*%_\\');
    await waitFor(() => expect(mocks.ors).toHaveLength(2));
    for (const f of mocks.ors) {
      // só as duas colunas previstas, cada valor entre aspas e sem caractere de sintaxe
      expect(f).toMatch(/^\w+\.ilike\."%[^"\\%_,()*]*%",phone\.ilike\."%[^"\\%_,()*]*%"(,.*)?$/);
      expect(f).not.toContain("id.neq");
    }
  });

  it("texto só com símbolos não consulta nada", async () => {
    await buscar('",()%');
    // espera o efeito rodar: nenhuma consulta sai
    await new Promise((r) => setTimeout(r, 50));
    expect(mocks.consultas).toBe(0);
  });
});
