import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cnpjValido, normalizarCnpj } from "@/lib/comum/cnpj";

/*
 * TEC-09: o CNPJ é texto. O alfanumérico (manual da Receita) não pode perder as
 * letras em nenhum ponto: formulário, consulta, servidor e gravação.
 */
describe("CNPJ numérico e alfanumérico (TEC-09)", () => {
  it("normaliza sem descartar letras nem zeros à esquerda", () => {
    expect(normalizarCnpj("12.ABC.345/01DE-35")).toBe("12ABC34501DE35");
    expect(normalizarCnpj(" 12.abc.345/01de-35 ")).toBe("12ABC34501DE35");
    expect(normalizarCnpj("01.222.333/0001-81")).toBe("01222333000181");
  });

  it("aceita o exemplo alfanumérico do manual da Receita", () => {
    expect(cnpjValido("12.ABC.345/01DE-35")).toBe(true);
    expect(cnpjValido("12abc34501de35")).toBe(true);
  });

  it("continua aceitando o CNPJ só de números", () => {
    expect(cnpjValido("11.222.333/0001-81")).toBe(true);
    expect(cnpjValido("11222333000181")).toBe(true);
  });

  it("recusa dígito verificador errado, tamanho errado, letra no DV e sequência repetida", () => {
    expect(cnpjValido("12.ABC.345/01DE-36")).toBe(false);
    expect(cnpjValido("11.222.333/0001-82")).toBe(false);
    expect(cnpjValido("12ABC34501DE3")).toBe(false);
    expect(cnpjValido("12ABC34501DEA5")).toBe(false);
    expect(cnpjValido("00000000000000")).toBe(false);
    expect(cnpjValido("")).toBe(false);
    // caractere fora da máscara não é "consertado" pela normalização
    expect(cnpjValido("11.222.333/0001-81!")).toBe(false);
    expect(cnpjValido('12.ABC.345/01DE-35"')).toBe(false);
  });

  it("formulários e servidor não voltam a tratar o CNPJ com onlyDigits", () => {
    for (const f of [
      "src/routes/_authenticated/comecar.tsx",
      "src/routes/_authenticated/admin/configuracoes.tsx",
      "src/lib/clientes/lookup.functions.ts",
      "src/routes/_authenticated/platform.create-shop.tsx",
    ]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/onlyDigits\(cnpj\)|cnpj\.replace\(\/\\D/);
      expect(src, f).toMatch(/normalizarCnpj/);
    }
    // a consulta valida o texto DIGITADO antes de normalizar, em todas as telas
    expect(readFileSync("src/routes/_authenticated/platform.create-shop.tsx", "utf8")).toMatch(
      /if \(!cnpjValido\(form\.cnpj\)\) return;\s*const canonico = normalizarCnpj\(form\.cnpj\)/,
    );
    expect(readFileSync("src/lib/clientes/lookup.functions.ts", "utf8")).toMatch(
      /if \(!cnpjValido\(digitado\)\)[\s\S]*normalizarCnpj\(digitado\)/,
    );
    // teclado de texto: o CNPJ novo tem letras
    expect(readFileSync("src/routes/_authenticated/comecar.tsx", "utf8")).not.toMatch(
      /id="comecar-cnpj"[\s\S]{0,200}inputMode="numeric"/,
    );
  });
});
