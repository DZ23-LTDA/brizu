import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ ors: [] as string[], consultas: 0, buscasRpc: [] as string[] }));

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
    // 3661: a busca de cliente é no servidor (brizu_lista_de_clientes); o texto vai como PARÂMETRO
    // _busca (não interpolado num filtro), então caractere de sintaxe nunca vira condição do PostgREST.
    rpc: (nome: string, args: unknown) => {
      mocks.consultas++;
      // recusa nome de função desconhecido: se a paleta passar a chamar outra rpc, o teste acusa em vez de
      // aceitar em silêncio (a busca de cliente é só brizu_lista_de_clientes).
      if (nome !== "brizu_lista_de_clientes") {
        throw new Error(`rpc inesperada na busca da paleta: ${nome}`);
      }
      mocks.buscasRpc.push(String((args as { _busca?: string } | null)?._busca ?? ""));
      return Promise.resolve({ data: { fichas: [] }, error: null });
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
    const injecao = 'ana",id.neq.0),or(name.ilike.*%_\\';
    await buscar(injecao);
    // só a busca de conversas ainda monta um .or() (contact_name/phone), e ele é escapado
    await waitFor(() => expect(mocks.ors).toHaveLength(1));
    for (const f of mocks.ors) {
      // só as duas colunas previstas, cada valor entre aspas e sem caractere de sintaxe
      expect(f).toMatch(/^\w+\.ilike\."%[^"\\%_,()*]*%",phone\.ilike\."%[^"\\%_,()*]*%"(,.*)?$/);
      expect(f).not.toContain("id.neq");
    }
    // a busca de cliente vai por função: o texto é PARÂMETRO (_busca), nunca um filtro interpolado,
    // então os caracteres de sintaxe não podem virar condição do PostgREST (o servidor escapa os curingas).
    await waitFor(() => expect(mocks.buscasRpc).toHaveLength(1));
    expect(mocks.buscasRpc[0]).toBe(injecao);
  });

  it("texto só com símbolos não consulta nada", async () => {
    await buscar('",()%');
    // espera o efeito rodar: nenhuma consulta sai
    await new Promise((r) => setTimeout(r, 50));
    expect(mocks.consultas).toBe(0);
  });
});
