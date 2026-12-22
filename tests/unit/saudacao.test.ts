import { describe, expect, it } from "vitest";
import { primeiroNome, saudacao } from "@/lib/conta/saudacao";

// PH-08: a saudação do painel usa o nome; sem nome, "Olá!"; nunca o e-mail.
describe("saudação do painel", () => {
  it.each([
    ["Ana Souza", "Olá, Ana."],
    ["  bia  ", "Olá, bia."],
    [null, "Olá!"],
    [undefined, "Olá!"],
    ["", "Olá!"],
    ["   ", "Olá!"],
    ["dona@loja.com.br", "Olá!"],
  ])("%j vira %j", (nome, esperado) => {
    expect(saudacao(nome)).toBe(esperado);
  });

  it("primeiro nome não carrega o resto nem o e-mail", () => {
    expect(primeiroNome("Maria da Silva")).toBe("Maria");
    expect(primeiroNome("x@y.z")).toBeNull();
  });
});
