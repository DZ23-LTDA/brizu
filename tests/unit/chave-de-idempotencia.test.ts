import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chaveDoEnvioGuardada, esquecerChaveDoEnvio } from "@/lib/comum/chave-de-idempotencia";

// A chave de idempotência do envio (criação de loja, migração 20261124002070):
// a mesma com os mesmos dados (inclusive depois de recarregar a página, pelo
// sessionStorage), nova com dados mudados ou depois do sucesso.

const NOME = "brizu:teste:envio";

beforeEach(() => {
  const mapa = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => mapa.get(k) ?? null,
    setItem: (k: string, v: string) => void mapa.set(k, v),
    removeItem: (k: string) => void mapa.delete(k),
  });
  esquecerChaveDoEnvio(NOME);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("chaveDoEnvioGuardada", () => {
  it("mesmos dados: a mesma chave (sobrevive a recarregar, pelo sessionStorage)", () => {
    const a = chaveDoEnvioGuardada(NOME, '{"name":"X"}');
    const b = chaveDoEnvioGuardada(NOME, '{"name":"X"}');
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(b).toBe(a);
  });

  it("dados mudados: chave nova", () => {
    const a = chaveDoEnvioGuardada(NOME, '{"name":"X"}');
    const b = chaveDoEnvioGuardada(NOME, '{"name":"Y"}');
    expect(b).not.toBe(a);
  });

  it("depois do sucesso, o mesmo formulário é outro envio", () => {
    const a = chaveDoEnvioGuardada(NOME, '{"name":"X"}');
    esquecerChaveDoEnvio(NOME);
    expect(chaveDoEnvioGuardada(NOME, '{"name":"X"}')).not.toBe(a);
  });

  it("sem crypto.randomUUID (contexto não seguro): UUID v4 por getRandomValues", () => {
    const original = crypto.randomUUID;
    Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
    try {
      const c = chaveDoEnvioGuardada(NOME, '{"name":"Z"}');
      expect(c).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
      Object.defineProperty(crypto, "randomUUID", { value: original, configurable: true });
    }
  });

  it("sessionStorage lê mas não grava (cota, modo privado): a memória da página manda", () => {
    const a = chaveDoEnvioGuardada(NOME, '{"name":"A"}');
    const mapa = new Map([[NOME, JSON.stringify({ dados: '{"name":"A"}', chave: a })]]);
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => mapa.get(k) ?? null,
      setItem: () => {
        throw new Error("cota");
      },
      removeItem: (k: string) => void mapa.delete(k),
    });
    const b = chaveDoEnvioGuardada(NOME, '{"name":"B"}');
    expect(b).not.toBe(a);
    // reenviar B (resposta perdida) usa a mesma chave, não uma nova a cada envio
    expect(chaveDoEnvioGuardada(NOME, '{"name":"B"}')).toBe(b);
  });

  it("armazenamento corrompido ou indisponível: sem erro, e a mesma chave pela memória da página", () => {
    sessionStorage.setItem(NOME, "{lixo");
    const a = chaveDoEnvioGuardada(NOME, "{}");
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("bloqueado");
      },
      setItem: () => {
        throw new Error("bloqueado");
      },
      removeItem: () => {
        throw new Error("bloqueado");
      },
    });
    // resposta perdida com o armazenamento bloqueado: reenviar NÃO gera outra loja
    expect(chaveDoEnvioGuardada(NOME, "{}")).toBe(a);
    expect(chaveDoEnvioGuardada(NOME, '{"name":"outro"}')).not.toBe(a);
    expect(() => esquecerChaveDoEnvio(NOME)).not.toThrow();
    expect(chaveDoEnvioGuardada(NOME, "{}")).not.toBe(a);
  });
});
