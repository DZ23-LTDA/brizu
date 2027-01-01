import { describe, expect, it, vi } from "vitest";

const { cancelar } = vi.hoisted(() => ({ cancelar: vi.fn() }));
// um DNS que nunca responde, até a consulta ser cancelada
vi.mock("node:dns/promises", () => ({
  Resolver: class {
    private soltar: (e: Error) => void = () => {};
    resolveTxt = () =>
      new Promise<string[][]>((_, falhar) => {
        this.soltar = falhar;
      });
    cancel = () => {
      cancelar();
      this.soltar(Object.assign(new Error("cancelada"), { code: "ECANCELLED" }));
    };
  },
}));

import { conferirPosse } from "@/lib/loja/posse-do-dominio.server";

const com = (registros: string[][]) => async () => registros;
const falha = (code: string) => async () => {
  throw Object.assign(new Error(code), { code });
};

describe("posse do domínio próprio", () => {
  it("confere o TXT em _brizu.<domínio>, mesmo em pedaços e entre outros", async () => {
    const pedidos: string[] = [];
    const resolver = async (nome: string) => {
      pedidos.push(nome);
      return [["v=spf1 -all"], ["brizu-verificacao=", "abc123"]];
    };
    expect(await conferirPosse("salao.com.br", "abc123", resolver)).toBe("conferida");
    expect(pedidos).toEqual(["_brizu.salao.com.br"]);
  });

  it.each([
    ["código de outra loja", com([["brizu-verificacao=outro"]]), "valor_errado"],
    ["código sem o prefixo", com([["abc123"]]), "valor_errado"],
    ["começo igual", com([["brizu-verificacao=abc1234"]]), "valor_errado"],
    ["nenhum registro", com([]), "sem_registro"],
    ["nome que não existe", falha("ENOTFOUND"), "sem_registro"],
    ["nome sem TXT", falha("ENODATA"), "sem_registro"],
    ["DNS fora do ar", falha("ETIMEOUT"), "nao_consultado"],
    ["servidor recusou", falha("ESERVFAIL"), "nao_consultado"],
  ])("%s: não prova a posse", async (_caso, resolver, certo) => {
    expect(await conferirPosse("salao.com.br", "abc123", resolver)).toBe(certo);
  });

  it("DNS que não responde é cortado, e não vira falta de registro", async () => {
    vi.useFakeTimers();
    const consulta = conferirPosse("salao.com.br", "abc123");
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await consulta).toBe("nao_consultado");
    expect(cancelar).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
