import { describe, expect, it } from "vitest";
import { soContatosPermitidos } from "@/lib/sofia/sofia-saida";

const nenhum = { telefone: 0, email: 0, codigo: 0 };

describe("soContatosPermitidos", () => {
  it.each([
    ["preço", "O corte sai por R$ 1.234,56 e o combo por R$ 2500,00."],
    ["faixa de preço", "Fica entre R$ 3000-5000, parcelado em 10x."],
    ["data", "Seu horário é 26/12/2026, ou 2026-12-27."],
    ["horário", "Atendemos das 09:00 - 18:30 (09h às 18h)."],
    ["CEP", "Rua das Flores, 100, CEP 30140-071 (ou 30140071)."],
    ["CNPJ", "CNPJ 12.345.678/0001-95 e 12345678000195."],
    ["código de confirmação", "Seu código de confirmação é 482913; protocolo 20261226."],
    ["período em anos", "Atendemos desde 2019-2026."],
    ["quantidades", "São 3 sessões de 45 min, 1500 pontos e 2 cupons."],
  ])("não mexe em %s", (_o, texto) => {
    expect(soContatosPermitidos(texto, [])).toEqual({ texto, trocas: nenhum });
  });

  it.each([
    "(11) 91111-2222",
    "11 91111 2222",
    "+55 11 91111-2222",
    "5511911112222",
    "11911112222",
    "91111-2222",
    "9 1111-2222",
    "11.91111.2222",
    "(31) 3222-1111",
  ])("barra o telefone %s", (telefone) => {
    const r = soContatosPermitidos(`Fale no ${telefone}.`, ["(31) 3333-4444"]);
    expect(r.texto).toBe("Fale no um telefone que não posso informar.");
    expect(r.trocas).toEqual({ ...nenhum, telefone: 1 });
  });

  it("vazios na lista não liberam nada", () => {
    const r = soContatosPermitidos("x@y.com", [null, undefined, "", "Rua 10"]);
    expect(r.trocas.email).toBe(1);
  });
});
