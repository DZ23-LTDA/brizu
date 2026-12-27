import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// Sem loja escolhida, o hook não adivinha (o fallback antigo pegava "a primeira
// loja de que a pessoa é membro"): devolve sem loja e não consulta o banco. Com
// loja, confere o vínculo DAQUELA pessoa com AQUELA loja antes de ler a loja.
type Consulta = { tabela: string; filtros: Record<string, unknown> };

const mocks = vi.hoisted(() => ({
  consultas: [] as Consulta[],
  // vínculos reais: só a pessoa-1 é membro, e só da shop-b
  membros: [{ user_id: "pessoa-1", shop_id: "shop-b" }],
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      const registro: Consulta = { tabela, filtros: {} };
      mocks.consultas.push(registro);
      const q = {
        select: () => q,
        eq: (coluna: string, valor: unknown) => {
          registro.filtros[coluna] = valor;
          return q;
        },
        limit: () => q,
        maybeSingle: () => {
          const f = registro.filtros;
          if (tabela === "shop_members") {
            const achou = mocks.membros.find(
              (m) => m.user_id === f.user_id && m.shop_id === f.shop_id,
            );
            return Promise.resolve({
              data: achou ? { shop_id: achou.shop_id } : null,
              error: null,
            });
          }
          return Promise.resolve({ data: { id: f.id, name: `Loja ${f.id}` }, error: null });
        },
      };
      return q;
    },
  },
}));

const { useCurrentShop } = await import("@/hooks/use-current-shop");

const tabelas = () => mocks.consultas.map((c) => c.tabela);

describe("useCurrentShop sem o fallback da primeira loja", () => {
  it("sem loja escolhida: nenhuma loja e nenhuma consulta", async () => {
    mocks.consultas = [];
    const { result } = renderHook(() => useCurrentShop("pessoa-1", null));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.shop).toBeNull();
    expect(result.current.error).toBeNull();
    expect(mocks.consultas).toEqual([]);
  });

  it("com a loja escolhida e vínculo: confere a pessoa e a loja, e lê só essa loja", async () => {
    mocks.consultas = [];
    const { result } = renderHook(() => useCurrentShop("pessoa-1", "shop-b"));
    await waitFor(() => expect(result.current.shop?.id).toBe("shop-b"));
    const vinculo = mocks.consultas.find((c) => c.tabela === "shop_members")!;
    expect(vinculo.filtros).toMatchObject({ user_id: "pessoa-1", shop_id: "shop-b" });
    const loja = mocks.consultas.find((c) => c.tabela === "shops")!;
    expect(loja.filtros.id).toBe("shop-b");
  });

  it("sem vínculo com a loja escolhida: sem loja, erro explícito e a loja nem é lida", async () => {
    mocks.consultas = [];
    const { result } = renderHook(() => useCurrentShop("pessoa-2", "shop-b"));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.shop).toBeNull();
    expect(result.current.error).toBe("sem acesso a este estabelecimento");
    expect(tabelas()).toContain("shop_members");
    expect(tabelas()).not.toContain("shops");
  });
});
