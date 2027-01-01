import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// G3: o lado do negócio da home, de /funcionalidades e de /planos abre pela dor
// financeira (falta sem aviso, horário vago, tempo no WhatsApp) e só promete o
// que o produto cumpre: nada de número inventado, "Premium" ou Sofia pronta.

function ler(rota: string): string {
  return readFileSync(new URL(`../../src/routes/${rota}`, import.meta.url), "utf8");
}

/** Texto do arquivo sem comentários (um "Premium" num comentário não aparece na tela). */
function semComentarios(codigo: string): string {
  return codigo
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

const home = ler("index.tsx");
const funcionalidades = ler("funcionalidades.tsx");
const planos = ler("planos.tsx");

/** Trecho de `codigo` entre dois marcadores, inclusive o primeiro. */
function trecho(codigo: string, de: string, ate: string): string {
  const inicio = codigo.indexOf(de);
  expect(inicio, `marcador ausente: ${de}`).toBeGreaterThanOrEqual(0);
  const fim = codigo.indexOf(ate, inicio + de.length);
  expect(fim, `marcador ausente: ${ate}`).toBeGreaterThan(inicio);
  return codigo.slice(inicio, fim);
}

const LADO_DO_NEGOCIO = {
  "home (cartão e bloco do negócio)": semComentarios(
    trecho(home, "Tenho um negócio", "</article>") +
      trecho(home, "const RECURSOS", "];") +
      trecho(home, "function ParaNegocios", "<img"),
  ),
  "/funcionalidades (meta e topo)": semComentarios(
    trecho(funcionalidades, "seoMeta({", "component:") +
      trecho(funcionalidades, 'data-conferido="funcionalidades-hero"', "</section>"),
  ),
  "/planos (calculadora)": semComentarios(trecho(planos, "ROI Calculator", "Guarantee Strip")),
};

describe("lado do negócio abre pela dor financeira (G3)", () => {
  for (const [onde, texto] of Object.entries(LADO_DO_NEGOCIO)) {
    it(`${onde}: fala da falta e do horário vago`, () => {
      expect(texto).toMatch(/\bfalta/i);
      expect(texto).toMatch(/horário vago|horário preenchido|horário perdido|horário de graça/i);
    });
  }

  it("home e /funcionalidades: falam do tempo gasto no WhatsApp e do recurso que resolve", () => {
    const homeNegocio = LADO_DO_NEGOCIO["home (cartão e bloco do negócio)"];
    expect(homeNegocio).toMatch(/whatsapp/i);
    expect(homeNegocio).toMatch(/agenda sozinho/i);
    expect(LADO_DO_NEGOCIO["/funcionalidades (meta e topo)"]).toMatch(/whatsapp/i);
  });

  it("cada dor da home vem com um recurso que já existe", () => {
    const recursos = LADO_DO_NEGOCIO["home (cartão e bloco do negócio)"];
    // lembrete 24 h e 2 h com confirmação por resposta (F27-2A, 24804c9)
    expect(recursos).toMatch(/confirma respondendo 1/);
    expect(recursos).toMatch(/sinal via Pix/i);
    expect(recursos).toMatch(/a qualquer hora/i);
  });
});

describe("só promessas que o produto cumpre (G3)", () => {
  for (const [onde, texto] of Object.entries(LADO_DO_NEGOCIO)) {
    it(`${onde}: sem termo vago, número inventado nem Sofia`, () => {
      expect(texto).not.toMatch(/premium/i);
      expect(texto).not.toMatch(/solução completa/i);
      // porcentagem de ganho ("reduz 40%", "até 30% menos faltas")
      expect(texto).not.toMatch(/\d+\s*%\s*(menos|a menos|de redução|mais)|reduz[^.]*\d+\s*%/i);
      expect(texto).not.toMatch(/\d+\s*x\s+mais/i);
      // a Sofia só volta como pronta depois do I1
      expect(texto).not.toMatch(/sofia/i);
    });
  }

  it("/planos: a calculadora não promete recuperar a perda nem usa fator inventado", () => {
    const calc = LADO_DO_NEGOCIO["/planos (calculadora)"];
    expect(calc).not.toMatch(/você recupera/i);
    expect(calc).not.toMatch(/\d+\s+clientes?\s+recuperad/i);
    // fator de "recuperação" multiplicando o custo (o antigo * 0.72)
    expect(calc).not.toMatch(/\*\s*0\.\d+/);
    expect(planos).not.toMatch(/ticketAverage\s*\*\s*\d+\s*\*\s*0\.\d+/);
  });

  it("/planos: o 'se paga com' é conta do preço do catálogo, não número fixo", () => {
    expect(planos).toMatch(/Math\.ceil\(precoMensalPro \/ ticketAverage\)/);
    expect(planos).toMatch(/STRIPE_CATALOG\.pro\.prices\.monthly\.amountCents \/ 100/);
    expect(LADO_DO_NEGOCIO["/planos (calculadora)"]).toMatch(/\{clientesQuePagamOPlano\}/);
  });

  it("/planos: o botão da calculadora leva ao cadastro, não ao próprio /planos", () => {
    const calc = LADO_DO_NEGOCIO["/planos (calculadora)"];
    // o botão é o componente comum, e é nele que o destino está escrito
    expect(calc).toMatch(/<BotaoTestarGratis formato="largo" \/>/);
    expect(ler("../components/public/botao-testar-gratis.tsx")).toMatch(
      /<Link to="\/login" search=\{\{ cadastro: true \}\}>/,
    );
    expect(calc).not.toMatch(/<Link to="\/planos"/);
  });
});
