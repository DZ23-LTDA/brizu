import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// O cartão da Sofia ("Suporte do Brizu") aparece nas páginas públicas e no /app. Com
// fundo branco fixo e texto do tema, no escuro o texto ficava quase invisível
// (1,70:1). Fundo e texto vêm do mesmo par de tokens do tema (card), definido
// nos dois temas.
const ler = (caminho: string) => readFileSync(resolve(__dirname, "../..", caminho), "utf8");
const componente = ler("src/components/public/FloatingWhatsApp.tsx");
const estilos = ler("src/styles.css");

/** className do elemento JSX cuja abertura contém o marcador (falha se não achar). */
function classeDoElemento(marcador: string): string[] {
  const posicao = componente.indexOf(marcador);
  if (posicao < 0) throw new Error(`marcador não encontrado: ${marcador}`);
  const abertura = componente.lastIndexOf("<", posicao);
  const fim = componente.indexOf(">", posicao);
  const tag = componente.slice(abertura, fim);
  const classe = tag.match(/className="([^"]+)"/);
  if (!classe) throw new Error(`className não encontrado no elemento de ${marcador}`);
  return classe[1].split(/\s+/);
}

/** Corpo do bloco CSS que começa no seletor exato (falha se não achar). */
function bloco(seletor: string): string {
  const inicio = estilos.indexOf(`${seletor} {`);
  if (inicio < 0) throw new Error(`bloco não encontrado: ${seletor}`);
  const fim = estilos.indexOf("\n}", inicio);
  if (fim < 0) throw new Error(`fechamento não encontrado: ${seletor}`);
  return estilos.slice(inicio, fim);
}

/** className da tag que envolve diretamente o texto (falha se não achar). */
function classeDaTagDoTexto(texto: string): string[] {
  const posicao = componente.indexOf(texto);
  if (posicao < 0) throw new Error(`texto não encontrado: ${texto}`);
  const abertura = componente.lastIndexOf("<", posicao);
  const tag = componente.slice(abertura, componente.indexOf(">", abertura));
  const classe = tag.match(/className="([^"]+)"/);
  if (!classe) throw new Error(`className não encontrado na tag de: ${texto}`);
  return classe[1].split(/\s+/);
}

describe("cartão de suporte da Sofia", () => {
  it("o cartão usa o fundo do tema, sem branco fixo", () => {
    const cartao = classeDoElemento("data-saindo={saindo}");
    expect(cartao).toContain("bg-card");
    expect(cartao).not.toContain("bg-white");
  });

  it("o texto da mensagem usa o par do fundo (card-foreground)", () => {
    const classe = classeDaTagDoTexto("Oi! Sou a Sofia");
    expect(classe).toContain("text-card-foreground");
    expect(classe).not.toContain("text-foreground");
  });

  it("o nome e a fala têm pesos distintos: o nome identifica, a fala é texto corrido", () => {
    // antes eram vizinhos (12 px em 700 e 14 px em 500): os dois pediam atenção igual
    const nome = classeDaTagDoTexto("Sofia · Suporte do Brizu");
    const fala = classeDaTagDoTexto("Oi! Sou a Sofia");
    expect(nome).toContain("font-semibold");
    expect(nome).not.toContain("font-bold"); // nunca 700 em 12 px
    expect(fala.filter((c) => c.startsWith("font-"))).toEqual([]);
    expect(fala).toContain("leading-snug");
  });

  it("o par card / card-foreground existe no tema claro e no escuro", () => {
    for (const seletor of [":root", ':root[data-theme="dark"]']) {
      const corpo = bloco(seletor);
      expect(corpo, seletor).toMatch(/--card:\s*\S/);
      expect(corpo, seletor).toMatch(/--card-foreground:\s*\S/);
    }
    // O Tailwind 4 só gera bg-card / text-card-foreground a partir do @theme.
    const tema = bloco("@theme inline");
    expect(tema).toMatch(/--color-card:\s*var\(--card\)/);
    expect(tema).toMatch(/--color-card-foreground:\s*var\(--card-foreground\)/);
  });
});
