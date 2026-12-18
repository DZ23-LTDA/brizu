import { beforeEach, describe, expect, it, vi } from "vitest";

// R22: a lista de lojas sai (200) mesmo sem avaliações ou serviços, mas a falha
// tem de aparecer no log, senão ninguém fica sabendo.

const estado = vi.hoisted(() => ({ falhar: new Set<string>() }));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler: (h: (a: { data: unknown }) => unknown) => async (a: { data: unknown }) =>
        h({ data: validar(a.data) }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/client", () => {
  const loja = { id: "1", slug: "zeta", name: "Zeta", business_type: "barbearia" };
  const consulta = (tabela: string) => {
    const resposta = () =>
      estado.falhar.has(tabela)
        ? { data: null, error: { code: "57014" } }
        : { data: tabela === "marketplace_shops" ? [loja] : [], error: null };
    const q: Record<string, unknown> = {
      then: (ok: (r: unknown) => unknown) => Promise.resolve(resposta()).then(ok),
    };
    for (const m of ["select", "in", "not", "ilike", "eq", "order", "limit"]) q[m] = () => q;
    q["maybeSingle"] = () => {
      const r = resposta();
      return Promise.resolve({ ...r, data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data });
    };
    return q;
  };
  return { supabase: { from: consulta } };
});

const { getMarketplaceShopProfile, listMarketplaceShops } =
  await import("@/lib/marketplace/marketplace.functions");

describe("leitura auxiliar do marketplace", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  beforeEach(() => {
    estado.falhar.clear();
    log.mockClear();
  });

  it("tudo certo: nada no log", async () => {
    await expect(listMarketplaceShops({ data: {} })).resolves.toMatchObject({ ok: true });
    expect(log).not.toHaveBeenCalled();
  });

  it.each([
    ["marketplace_shop_stats", "avaliações da lista"],
    ["public_services", "serviços da lista"],
  ])("falha em %s: a lista sai e o log diz o quê", async (tabela, o_que) => {
    estado.falhar.add(tabela);
    await expect(listMarketplaceShops({ data: {} })).resolves.toMatchObject({ ok: true });
    expect(log).toHaveBeenCalledWith("[marketplace] leitura auxiliar falhou", {
      o_que,
      code: "57014",
    });
  });

  it.each([
    ["marketplace_shop_stats", "avaliações da loja"],
    ["public_services", "serviços da loja"],
  ])("falha em %s: a página da loja sai e o log diz o quê", async (tabela, o_que) => {
    estado.falhar.add(tabela);
    await expect(getMarketplaceShopProfile({ data: { slug: "zeta" } })).resolves.toMatchObject({
      ok: true,
    });
    expect(log).toHaveBeenCalledWith("[marketplace] leitura auxiliar falhou", {
      o_que,
      code: "57014",
    });
  });
});
