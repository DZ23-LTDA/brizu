/**
 * CSV sem fórmula (R64). O ataque: a pessoa se cadastra com um nome que é uma fórmula, a dona exporta os
 * recebimentos e a planilha executa.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gerarCsv } from "@/lib/comum/csv";

const linha = (celula: string | number | null | undefined, separador?: ";" | ",") =>
  gerarCsv([[celula, "fim"]], separador)
    .slice(1)
    .trimEnd();

describe("gerarCsv", () => {
  it.each([
    ["=1+1", "'=1+1;fim"],
    ["+55 61 98765-4321", "'+55 61 98765-4321;fim"],
    ["-2+3", "'-2+3;fim"],
    ["@SUM(A1)", "'@SUM(A1);fim"],
    ["  =1+1", "  '=1+1;fim"],
    ["\t=1+1", '"\t\'=1+1";fim'],
    ["\r=1+1", '"\r\'=1+1";fim'],
    ["Ana\n=1+1", '"Ana\n\'=1+1";fim'],
    ["\uFF1D1+1", "'\uFF1D1+1;fim"],
    ['=HYPERLINK("http://x","y")', '"\'=HYPERLINK(""http://x"",""y"")";fim'],
  ])("ataque: %j sai como texto", (ataque, esperado) => {
    expect(linha(ataque)).toBe(esperado);
  });

  it("ataque: fórmula depois do separador do outro idioma, nos dois formatos", () => {
    expect(linha("Ana,=1+1")).toBe('"Ana,\'=1+1";fim');
    expect(linha("Ana;=1+1", ",")).toBe('"Ana;\'=1+1",fim');
    expect(linha('Ana;"=1+1', ",")).toBe('"Ana;""\'=1+1",fim');
  });

  it("texto comum, número e vazio saem como são", () => {
    expect(linha("Ana Maria d'Ávila-Souza")).toBe("Ana Maria d'Ávila-Souza;fim");
    expect(linha("a@b.example")).toBe("a@b.example;fim");
    expect(linha(-1250)).toBe("-1250;fim");
    expect(linha(null)).toBe(";fim");
    expect(linha('Studio "X"; filial')).toBe('"Studio ""X""; filial";fim');
  });

  it("começa com BOM e termina cada linha com CRLF", () => {
    expect(gerarCsv([["a"], ["b"]])).toBe("\uFEFFa\r\nb\r\n");
  });
});

it("nenhum outro arquivo do src monta CSV à mão", () => {
  const src = join(__dirname, "..", "..", "src");
  const fora = readdirSync(src, { recursive: true, encoding: "utf8" })
    .map((arquivo) => arquivo.replaceAll("\\", "/"))
    .filter((arquivo) => /\.tsx?$/.test(arquivo) && arquivo !== "lib/comum/csv.ts")
    .filter((arquivo) => readFileSync(join(src, arquivo), "utf8").includes("text/csv"));
  expect(fora).toEqual([]);
});
