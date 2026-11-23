import { describe, expect, it, beforeEach, vi } from "vitest";

/**
 * O login com Google do Barber ficou quebrado porque getAuthRedirectBase()
 * devolvia o domínio canônico (`https://dz23barber.com.br`) mesmo para quem
 * entrava por `https://www.dz23barber.com.br`.
 *
 * As duas origens respondem 200 e nenhuma redireciona para a outra, e o
 * padrão do supabase-js v2 é PKCE: o code_verifier fica no localStorage da
 * origem que INICIA o fluxo. Voltar noutra origem = sem verifier = troca do
 * code falha = pessoa de volta no login, deslogada.
 *
 * Vale igual para link de e-mail e reset de senha, que usam a mesma base.
 */
describe("getAuthRedirectBase acompanha a origem do navegador", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  const comOrigem = async (origem: string) => {
    // jsdom não deixa reatribuir location; substituir o objeto inteiro sim.
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, origin: origem, href: `${origem}/login` },
    });
    const { getAuthRedirectBase } = await import("@/lib/public-url");
    return getAuthRedirectBase();
  };

  it("em www devolve www (e NÃO o ápice)", async () => {
    expect(await comOrigem("https://www.dz23barber.com.br")).toBe("https://www.dz23barber.com.br");
  });

  it("no ápice devolve o ápice (e NÃO o www)", async () => {
    expect(await comOrigem("https://dz23barber.com.br")).toBe("https://dz23barber.com.br");
  });

  it("em localhost devolve localhost", async () => {
    expect(await comOrigem("http://localhost:3000")).toBe("http://localhost:3000");
  });

  it("concentra callbacks no login e preserva o destino interno codificado", async () => {
    const { buildAuthCallbackUrl } = await import("@/lib/public-url");
    expect(
      buildAuthCallbackUrl("/admin/agenda?profissional=qa#hoje", "https://www.dz23barber.com.br"),
    ).toBe(
      "https://www.dz23barber.com.br/login?redirect=%2Fadmin%2Fagenda%3Fprofissional%3Dqa%23hoje",
    );
  });
});
