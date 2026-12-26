import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: {
    user: { id: "user-1" },
    loading: false,
  },
  shopFilters: [] as Array<[string, unknown]>,
}));

function queryResult<T>(data: T) {
  const result = { data, error: null };
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn((column: string, value: unknown) => {
      if (column === "business_type") mocks.shopFilters.push([column, value]);
      return query;
    }),
    in: vi.fn(() => query),
    then: <TResult1 = typeof result, TResult2 = never>(
      onfulfilled?: ((value: typeof result) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ) => Promise.resolve(result).then(onfulfilled, onrejected),
  };
  return query;
}

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      if (table === "user_roles") return queryResult([]);
      if (table === "shop_members") {
        return queryResult([
          { shop_id: "barber-1", role: "owner" },
          { shop_id: "beauty-1", role: "owner" },
        ]);
      }
      if (table === "shops") return queryResult([{ id: "barber-1", name: "Barber QA" }]);
      throw new Error(`unexpected table: ${table}`);
    },
    rpc: (name: string) => {
      if (name === "brizu_minhas_fichas")
        return Promise.resolve({ data: [{ id: "client-1", shop_id: "beauty-1" }], error: null });
      if (name !== "my_professional_records") throw new Error(`unexpected RPC: ${name}`);
      return Promise.resolve({
        data: [
          { shop_id: "barber-1", active: true },
          { shop_id: "beauty-1", active: true },
        ],
        error: null,
      });
    },
  },
}));

import { useUserContexts } from "@/hooks/use-contexts";

describe("useUserContexts vertical boundary", () => {
  beforeEach(() => {
    localStorage.clear();
    mocks.shopFilters.length = 0;
  });

  it("oferece apenas contextos de barbearia e mantém o fallback genérico /app", async () => {
    const { result } = renderHook(() => useUserContexts());

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(mocks.shopFilters).toContainEqual(["business_type", "barbearia"]);
    expect(result.current.contexts.filter((context) => context.shopId)).toEqual([
      expect.objectContaining({ kind: "admin", shopId: "barber-1", path: "/admin" }),
      expect.objectContaining({
        kind: "professional",
        shopId: "barber-1",
        path: "/professional",
      }),
    ]);
    expect(result.current.contexts).toContainEqual(
      expect.objectContaining({ label: "Minha conta", path: "/app" }),
    );
    expect(result.current.contexts).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ shopId: "beauty-1" })]),
    );
  });
});
