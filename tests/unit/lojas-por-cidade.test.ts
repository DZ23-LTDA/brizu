// R58 F0.4b: as páginas de cidade são contadas pelas LOJAS que elas listam (marketplace_shops,
// com o filtro de listMarketplaceShops), não pelos perfis do catálogo.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  chamadas: [] as unknown[][],
  linhas: [] as unknown[],
}));

vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: mocks.from } }));

type Consulta = Record<string, unknown>;
function consulta(): Consulta {
  const q: Consulta = {
    then: (ok: (r: unknown) => unknown) =>
      Promise.resolve({ data: mocks.linhas.splice(0), error: null }).then(ok),
  };
  for (const nome of ["select", "in", "not", "order", "limit", "gt"]) {
    q[nome] = (...args: unknown[]) => {
      mocks.chamadas.push([nome, ...args]);
      return q;
    };
  }
  return q;
}

beforeEach(() => {
  vi.resetModules();
  mocks.chamadas.length = 0;
  mocks.from.mockReset();
  mocks.from.mockImplementation(consulta);
});

describe("lojas por cidade", () => {
  it("lê as lojas da vitrine com o filtro da página e descarta estado mal gravado", async () => {
    mocks.linhas = [
      { id: "a", state: "DF", city: "Brasília" },
      { id: "b", state: "df", city: "Brasilia" },
      { id: "c", state: " DF", city: "Brasília" },
      { id: "d", state: null, city: "Brasília" },
    ];
    const { lojasPorCidade } = await import("@/lib/marketplace/cidades-do-catalogo.server");
    const { CURRENT_VERTICAL } = await import("@/lib/marketplace/current-vertical");
    expect(await lojasPorCidade()).toEqual([
      expect.objectContaining({ uf: "DF", chave: "brasilia", perfis: 2 }),
    ]);
    expect(mocks.from).toHaveBeenCalledWith("marketplace_shops");
    expect(mocks.chamadas).toContainEqual([
      "in",
      "business_type",
      [...CURRENT_VERTICAL.businessTypes],
    ]);
    expect(mocks.chamadas).toContainEqual(["not", "slug", "is", null]);
  });

  it("a tela não espera pelos links mais que ESPERA_DAS_PAGINAS_MS", async () => {
    vi.useFakeTimers();
    try {
      const mod = await import("@/lib/marketplace/cidades-do-catalogo.server");
      const cache = mod.criarCacheDeCidades({
        ler: () => new Promise(() => undefined),
        agora: Date.now,
        avisarFalha: vi.fn(),
        esperaMs: mod.ESPERA_DAS_PAGINAS_MS,
      });
      const recusa = expect(cache.obter()).rejects.toBeInstanceOf(mod.LeituraDeCidadesLenta);
      await vi.advanceTimersByTimeAsync(mod.ESPERA_DAS_PAGINAS_MS);
      await recusa;
    } finally {
      vi.useRealTimers();
    }
  });
});
