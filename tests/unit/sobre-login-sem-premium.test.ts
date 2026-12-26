import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FUNCOES_DE_TODO_PLANO } from "@/data/planos";

// G3 (resto): a página Sobre e o painel do login trocam o termo vago "premium"
// pelo que todo plano entrega, com as mesmas palavras de /planos
// (FUNCOES_DE_TODO_PLANO, que aponta cada promessa para plan_entitlements).

function ler(rota: string): string {
  return readFileSync(new URL(`../../src/routes/${rota}`, import.meta.url), "utf8");
}

/** Texto do arquivo sem comentários (comentário não aparece na tela). */
function semComentarios(codigo: string): string {
  return codigo
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

/** Trecho de `codigo` entre dois marcadores, inclusive o primeiro. */
function trecho(codigo: string, de: string, ate: string): string {
  const inicio = codigo.indexOf(de);
  expect(inicio, `marcador ausente: ${de}`).toBeGreaterThanOrEqual(0);
  const fim = codigo.indexOf(ate, inicio + de.length);
  expect(fim, `marcador ausente: ${ate}`).toBeGreaterThan(inicio);
  return codigo.slice(inicio, fim);
}

const sobre = semComentarios(ler("sobre.tsx"));
const login = semComentarios(ler("login.tsx"));

const TEXTOS = {
  "/sobre (meta, topo e missão)":
    trecho(sobre, "seoMeta({", "component:") +
    trecho(sobre, 'data-conferido="sobre-hero"', "</section>") +
    trecho(sobre, 'title="Missão"', "/>"),
  "/login (painel do negócio)": trecho(login, "Gestão profissional para negócios", "</p>"),
};

/** Recurso citado no texto → promessa de /planos que o cobre. */
const RECURSOS: Array<[RegExp, (typeof FUNCOES_DE_TODO_PLANO)[number]]> = [
  [/agenda online/i, "Agenda online e link de agendamento"],
  [/sinal via Pix/i, "Sinal via Pix contra falta"],
  [/lembretes( automáticos)? no WhatsApp/i, "Lembretes automáticos no WhatsApp"],
  [/\bcaixa\b/i, "Caixa, comandas e estoque"],
  [/comiss(ão|ões)/i, "Comissões e metas do mês por profissional (valor e atendimentos)"],
];

describe("Sobre e login sem 'premium' (G3)", () => {
  it("arquivos inteiros (fora de comentário): sem premium, 'definitiva' nem IA", () => {
    for (const texto of [sobre, login]) {
      expect(texto).not.toMatch(/premium/i);
      expect(texto).not.toMatch(/definitiva|inteligência artificial/i);
    }
  });

  for (const [onde, texto] of Object.entries(TEXTOS)) {
    it(`${onde}: sem termo vago`, () => {
      expect(texto).not.toMatch(/premium/i);
      expect(texto).not.toMatch(/definitiva|solução completa/i);
      // a Sofia (IA) só volta como pronta depois do I1
      expect(texto).not.toMatch(/sofia|inteligência artificial/i);
    });

    it(`${onde}: cita recursos, e cada um é promessa de todo plano em /planos`, () => {
      const citados = RECURSOS.filter(([re]) => re.test(texto));
      expect(citados.length).toBeGreaterThanOrEqual(3);
      for (const [, promessa] of citados) expect(FUNCOES_DE_TODO_PLANO).toContain(promessa);
    });
  }

  it("'as mesmas funções em todo plano' bate com /planos", () => {
    expect(TEXTOS["/sobre (meta, topo e missão)"]).toMatch(/as mesmas funções em todo plano/);
    expect(TEXTOS["/login (painel do negócio)"]).toMatch(/as mesmas funções em todo plano/);
    expect(semComentarios(ler("../data/planos.ts"))).toMatch(/As mesmas funções de todo plano/);
  });
});
