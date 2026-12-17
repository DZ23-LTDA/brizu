import { describe, expect, it, vi } from "vitest";

import type { UserContext } from "@/lib/loja/active-context";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

const { resolverLojaAtiva } = await import("@/hooks/use-active-shop");

const ctx = (kind: UserContext["kind"], shopId?: string): UserContext =>
  ({ key: `${kind}:${shopId ?? "-"}`, kind, shopId, label: "", path: "/" }) as UserContext;

describe("resolverLojaAtiva", () => {
  it("usa o contexto escolhido no seletor", () => {
    const contextos = [ctx("admin", "a"), ctx("admin", "b")];
    expect(resolverLojaAtiva(contextos, contextos[1], "admin")).toBe("b");
  });

  it("sem escolha e com uma loja só, é ela", () => {
    // admin e profissional da mesma loja contam como uma loja
    const contextos = [ctx("admin", "a"), ctx("professional", "a"), ctx("customer")];
    expect(resolverLojaAtiva(contextos, null)).toBe("a");
    expect(resolverLojaAtiva(contextos, null, "admin")).toBe("a");
  });

  it("sem escolha e com mais de uma loja, não adivinha", () => {
    const contextos = [ctx("admin", "a"), ctx("admin", "b")];
    expect(resolverLojaAtiva(contextos, null, "admin")).toBeNull();
    expect(resolverLojaAtiva(contextos, null)).toBeNull();
  });

  it("filtra pelo tipo de tela", () => {
    // dono da A e profissional na B: no admin é a A; no painel do profissional, a B
    const contextos = [ctx("admin", "a"), ctx("professional", "b")];
    expect(resolverLojaAtiva(contextos, null, "admin")).toBe("a");
    expect(resolverLojaAtiva(contextos, null, "professional")).toBe("b");
    expect(resolverLojaAtiva(contextos, null)).toBeNull();
  });

  it("o contexto escolhido só vale para o tipo de tela que a pessoa tem naquela loja", () => {
    // dono da Y e cliente da X, com "cliente da X" escolhido no seletor
    const contextos = [ctx("admin", "y"), ctx("customer", "x")];
    expect(resolverLojaAtiva(contextos, contextos[1], "admin")).toBe("y");
    expect(resolverLojaAtiva(contextos, contextos[1])).toBe("y");
    // dono de X e de Y com "profissional da X" escolhido: no admin continua X
    const equipe = [ctx("admin", "x"), ctx("admin", "y"), ctx("professional", "x")];
    expect(resolverLojaAtiva(equipe, equipe[2], "admin")).toBe("x");
    // profissional só da X escolhido, admin só da Y: no admin é a Y
    const misto = [ctx("admin", "y"), ctx("professional", "x")];
    expect(resolverLojaAtiva(misto, misto[1], "admin")).toBe("y");
  });

  it("cliente de uma loja não vira operador dela", () => {
    expect(resolverLojaAtiva([ctx("customer", "a"), ctx("customer")], null)).toBeNull();
  });

  it("sem contexto algum, nada", () => {
    expect(resolverLojaAtiva([], null)).toBeNull();
  });
});
