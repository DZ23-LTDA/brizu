import { describe, expect, it } from "vitest";

import { resumoDaCaixa } from "@/lib/email/caixa-do-endereco.server";

/** Quais endereços dividem o mesmo teto de mensagens: convites, primeiro e-mail e resgate. */
const mesmaCaixa = (a: string, b: string) => resumoDaCaixa(a) === resumoDaCaixa(b);

describe("a caixa em que o e-mail cai", () => {
  it.each([
    ["maiúsculas e espaços", " Ana@Clinica.com.br ", "ana@clinica.com.br"],
    ["“+qualquer” em domínio próprio", "ana+1@clinica.com.br", "ana+2@clinica.com.br"],
    ["pontos no Gmail", "a.n.a@gmail.com", "ana@googlemail.com"],
  ])("%s: a mesma caixa", (_nome, a, b) => {
    expect(mesmaCaixa(a, b)).toBe(true);
  });

  it.each([
    ["pontos em domínio próprio", "ana.silva@clinica.com.br", "anasilva@clinica.com.br"],
    ["pontos no Outlook", "ana.silva@outlook.com", "anasilva@outlook.com"],
    ["o mesmo nome em outro domínio", "ana@clinica.com.br", "ana@salao.com.br"],
    ["hífen", "ana-1@clinica.com.br", "ana-2@clinica.com.br"],
  ])("%s: pessoas diferentes, tetos diferentes", (_nome, a, b) => {
    expect(mesmaCaixa(a, b)).toBe(false);
  });
});
