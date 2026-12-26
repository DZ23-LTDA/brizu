import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// G3: o cabeçalho público diz o que o Brizu faz, sem termo vago.
const cabecalho = readFileSync(
  resolve(__dirname, "../..", "src/components/public/public-header.tsx"),
  "utf8",
);

describe("texto do cabeçalho público", () => {
  it("sem 'Plataforma Premium'", () => {
    expect(cabecalho).not.toMatch(/Plataforma Premium/i);
  });

  it("diz o que o produto faz", () => {
    // lê o código-fonte (não a tela): cada frase no seu lado; a renderização é conferida em
    // tests/dom/cabecalho-subtitulo-por-aba.test.tsx
    expect(cabecalho).toMatch(
      /ladoDoCliente\s*\?\s*"Agendamento rápido, sem complicação"\s*:\s*"Agenda e gestão sem complicação"/,
    );
  });

  // WCAG 2.5.3: quem usa comando de voz diz o que vê; um aria-label no link do
  // logotipo trocava o texto visível por outro
  it("o nome do link do logotipo sai do conteúdo, com 'Início' e 'Brizu' no celular", () => {
    expect(cabecalho).not.toMatch(/aria-label="Brizu/);
    expect(cabecalho).toContain('<span className="sr-only sm:hidden">Brizu</span>');
    expect(cabecalho).toContain('<span className="sr-only">— Início</span>');
  });
});

// I1: a Sofia não é prometida antes de ser provada; a tela de login também não
describe("texto da tela de login", () => {
  const login = readFileSync(resolve(__dirname, "../..", "src/routes/login.tsx"), "utf8");

  it("não promete a Sofia", () => {
    expect(login).not.toMatch(/Sofia/);
  });

  it("descreve o que já existe: agenda, clientes, lembretes no WhatsApp e financeiro", () => {
    expect(login.replace(/\s+/g, " ")).toContain(
      "Agenda, clientes, lembretes no WhatsApp e financeiro para beleza, estética e bem-estar, com atendimento individual e hora marcada.",
    );
  });
});
