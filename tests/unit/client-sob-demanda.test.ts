import { describe, expect, it, vi } from "vitest";
import { carregadorSobDemanda } from "@/integrations/supabase/client-sob-demanda";

// Hidratação do /agendar, fatia 3: o cliente do Supabase baixa sob demanda.
// Chamadas ao mesmo tempo têm de receber a MESMA instância (uma sessão só) e
// uma falha de rede não pode travar as tentativas seguintes.

function adiada<T>() {
  let resolver!: (v: T) => void;
  let rejeitar!: (e: unknown) => void;
  const promessa = new Promise<T>((ok, erro) => {
    resolver = ok;
    rejeitar = erro;
  });
  return { promessa, resolver, rejeitar };
}

describe("carregadorSobDemanda", () => {
  it("chamadas simultâneas: uma importação só e a mesma instância para todas", async () => {
    const cliente = { id: "único" };
    const pendente = adiada<typeof cliente>();
    const importar = vi.fn(() => pendente.promessa);
    const carregar = carregadorSobDemanda(importar);
    const [a, b, c] = [carregar(), carregar(), carregar()];
    pendente.resolver(cliente);
    expect(await Promise.all([a, b, c])).toEqual([cliente, cliente, cliente]);
    expect((await a) === (await c)).toBe(true);
    expect(await carregar()).toBe(cliente);
    expect(importar).toHaveBeenCalledTimes(1);
  });

  it("falha: quem esperava recebe o erro, e a próxima chamada tenta de novo", async () => {
    const cliente = { id: "depois" };
    const primeira = adiada<typeof cliente>();
    const importar = vi
      .fn<() => Promise<typeof cliente>>()
      .mockReturnValueOnce(primeira.promessa)
      .mockResolvedValueOnce(cliente);
    const carregar = carregadorSobDemanda(importar);
    const [a, b] = [carregar(), carregar()];
    primeira.rejeitar(new Error("rede caiu"));
    await expect(a).rejects.toThrow("rede caiu");
    await expect(b).rejects.toThrow("rede caiu");
    expect(await carregar()).toBe(cliente);
    expect(await carregar()).toBe(cliente);
    expect(importar).toHaveBeenCalledTimes(2);
  });

  it("download demorado: no prazo quem esperava recebe erro, e a MESMA importação segue valendo", async () => {
    vi.useFakeTimers();
    try {
      const cliente = { id: "único" };
      let chegar!: (c: typeof cliente) => void;
      const importar = vi.fn(() => new Promise<typeof cliente>((ok) => (chegar = ok)));
      const carregar = carregadorSobDemanda(importar, 1_000);
      const primeira = carregar().then(
        () => "veio",
        (e: Error) => e.message,
      );
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await primeira).toBe("cliente demorou demais");
      // a chamada seguinte não começa outra importação: espera a mesma
      const segunda = carregar();
      chegar(cliente);
      expect(await segunda).toBe(cliente);
      expect(await carregar()).toBe(cliente);
      expect(importar).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("o cliente de verdade sai do mesmo módulo nas duas chamadas", async () => {
    vi.resetModules();
    vi.doMock("@/integrations/supabase/client", () => ({ supabase: { marca: "cliente" } }));
    const { carregarSupabase } = await import("@/integrations/supabase/client-sob-demanda");
    const [a, b] = await Promise.all([carregarSupabase(), carregarSupabase()]);
    expect(a).toEqual({ marca: "cliente" });
    expect(a).toBe(b);
    vi.doUnmock("@/integrations/supabase/client");
  });
});
