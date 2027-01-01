import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { UserContext } from "@/lib/loja/active-context";

const mocks = vi.hoisted(() => ({
  auth: { user: { id: "dono" } as { id: string } | null, loading: false },
  contextos: {
    contexts: [] as UserContext[],
    active: null as UserContext | null,
    loading: false,
  },
  chamadas: [] as Array<[string | null | undefined, string | null | undefined]>,
  lojaAnterior: null as { id: string } | null,
}));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/hooks/use-contexts", () => ({ useUserContexts: () => mocks.contextos }));
vi.mock("@/hooks/use-current-shop", () => ({
  useCurrentShop: (userId: string | null | undefined, shopId?: string | null) => {
    mocks.chamadas.push([userId, shopId]);
    // se o hook chamasse com userId e sem shopId, o useCurrentShop real cairia
    // no fallback legado ("primeira loja"); aqui isso vira uma loja errada visível
    if (userId && !shopId) return { shop: { id: "PRIMEIRA" }, loading: false, error: null };
    if (mocks.lojaAnterior) return { shop: mocks.lojaAnterior, loading: true, error: null };
    return { shop: shopId ? { id: shopId } : null, loading: false, error: null };
  },
}));

import { useActiveShop } from "@/hooks/use-active-shop";

const ctx = (kind: UserContext["kind"], shopId?: string): UserContext =>
  ({ key: `${kind}:${shopId ?? "-"}`, kind, shopId, label: "", path: "/" }) as UserContext;

describe("useActiveShop", () => {
  beforeEach(() => {
    mocks.auth = { user: { id: "dono" }, loading: false };
    mocks.contextos = { contexts: [], active: null, loading: false };
    mocks.chamadas = [];
    mocks.lojaAnterior = null;
  });

  it("com duas lojas e nada escolhido: não consulta e pede escolha", () => {
    mocks.contextos.contexts = [ctx("admin", "a"), ctx("admin", "b")];
    const { result } = renderHook(() => useActiveShop({ kind: "admin" }));
    expect(result.current.shop).toBeNull();
    expect(result.current.precisaEscolher).toBe(true);
    // nunca entrega o fallback "primeira loja"
    expect(mocks.chamadas.every(([userId, shopId]) => !userId && !shopId)).toBe(true);
  });

  it("dono de uma loja só, sem nada escolhido, recebe a loja", () => {
    mocks.contextos.contexts = [ctx("admin", "a"), ctx("customer")];
    const { result } = renderHook(() => useActiveShop({ kind: "admin" }));
    expect(result.current.shop).toEqual({ id: "a" });
    expect(result.current.precisaEscolher).toBe(false);
    expect(mocks.chamadas.at(-1)).toEqual(["dono", "a"]);
  });

  it("enquanto os contextos carregam, não consulta loja nenhuma", () => {
    mocks.contextos = { contexts: [ctx("admin", "a")], active: null, loading: true };
    const { result } = renderHook(() => useActiveShop({ kind: "admin" }));
    expect(result.current.loading).toBe(true);
    expect(result.current.shop).toBeNull();
    expect(result.current.precisaEscolher).toBe(false);
    expect(mocks.chamadas.every(([userId, shopId]) => !userId && !shopId)).toBe(true);
  });

  it("na troca A→B, não entrega a A enquanto a B carrega", () => {
    const a = ctx("admin", "a");
    const b = ctx("admin", "b");
    mocks.contextos = { contexts: [a, b], active: b, loading: false };
    // o useCurrentShop ainda guarda a A (estado anterior) ao receber o id da B
    mocks.lojaAnterior = { id: "a" };
    const { result } = renderHook(() => useActiveShop({ kind: "admin" }));
    expect(result.current.shopId).toBe("b");
    expect(result.current.shop).toBeNull();
  });

  it("só cliente (sem loja para operar): não é 'escolher loja'", () => {
    mocks.contextos.contexts = [ctx("customer", "x"), ctx("customer")];
    const { result } = renderHook(() => useActiveShop({ kind: "admin" }));
    expect(result.current.shop).toBeNull();
    expect(result.current.precisaEscolher).toBe(false);
  });

  it("deslogado: nada", () => {
    mocks.auth = { user: null, loading: false };
    mocks.contextos.contexts = [];
    const { result } = renderHook(() => useActiveShop({ kind: "admin" }));
    expect(result.current.shop).toBeNull();
    expect(result.current.precisaEscolher).toBe(false);
  });
});
