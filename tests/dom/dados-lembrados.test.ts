// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  esquecerDadosLembrados,
  lembrarDados,
  lerDadosLembrados,
} from "@/lib/comum/dados-lembrados";

/*
 * G6, Parte C (a): nome e telefone ficam só neste navegador, só com opt-in, e
 * "Esquecer meus dados" apaga. Valor corrompido não quebra a tela: some.
 */
const CHAVE = "brizu:dados-lembrados:v1";

afterEach(() => window.localStorage.clear());

describe("dados lembrados no aparelho", () => {
  it("lembra, relê e esquece", () => {
    expect(lerDadosLembrados()).toBeNull();
    lembrarDados({ nome: "  Ana Souza ", telefone: "(61) 98100-3000" });
    expect(lerDadosLembrados()).toEqual({ nome: "Ana Souza", telefone: "(61) 98100-3000" });
    esquecerDadosLembrados();
    expect(lerDadosLembrados()).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });

  it.each([
    ["JSON quebrado", "{nome"],
    ["sem telefone", JSON.stringify({ nome: "Ana" })],
    ["telefone curto", JSON.stringify({ nome: "Ana", telefone: "1234" })],
    ["nome curto", JSON.stringify({ nome: "A", telefone: "61981003000" })],
    ["tipos errados", JSON.stringify({ nome: 1, telefone: ["x"] })],
    ["texto solto", JSON.stringify("abc")],
    ["literal null", "null"],
    ["sem data", JSON.stringify({ nome: "Ana", telefone: "61981003000" })],
  ])("%s: descarta e apaga", (_nome, bruto) => {
    window.localStorage.setItem(CHAVE, bruto);
    expect(lerDadosLembrados()).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });

  it("mais de 90 dias depois, some sozinho", () => {
    const dia = 24 * 60 * 60 * 1000;
    const t0 = Date.parse("2026-12-09T12:00:00Z");
    lembrarDados({ nome: "Ana Souza", telefone: "61981003000" }, t0);
    expect(lerDadosLembrados(t0 + 89 * dia)).not.toBeNull();
    expect(lerDadosLembrados(t0 + 91 * dia)).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });

  it("guarda só nome, telefone e a data, com tamanho limitado", () => {
    lembrarDados({ nome: "x".repeat(200), telefone: "6".repeat(40) });
    const salvo = JSON.parse(window.localStorage.getItem(CHAVE)!);
    expect(Object.keys(salvo).sort()).toEqual(["em", "nome", "telefone"]);
    expect(salvo.nome).toHaveLength(80);
    expect(salvo.telefone).toHaveLength(20);
  });
});
