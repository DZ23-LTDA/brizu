import { describe, expect, it } from "vitest";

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
});
