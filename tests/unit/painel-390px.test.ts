import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * Painel da dona a 390 px (PLANO-BRIZU 2.3e). O jsdom não faz layout, então a
 * guarda é no código: nas telas do painel, nenhuma largura fixa ou mínima de
 * 300 px ou mais vale no celular (sem prefixo sm:/md:/lg:/xl:). Com o recuo do
 * layout, sobram ~358 px úteis a 390 px.
 */
const PASTA = "src/routes/_authenticated/admin";
// telas do painel e os componentes que só elas usam
const PASTAS = [PASTA, "src/components/admin", "src/components/agenda"];

function arquivos(pasta: string): string[] {
  return readdirSync(pasta, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? arquivos(join(pasta, e.name))
      : e.name.endsWith(".tsx")
        ? [join(pasta, e.name)]
        : [],
  );
}

// classe sem prefixo de tela: começo, espaço, aspas ou crase antes
const LARGURA_FIXA = /(?:^|[\s"'`])((?:min-)?w-\[(\d+)px\])/g;

describe("painel a 390 px", () => {
  it("nenhuma largura fixa ou mínima >= 300 px sem prefixo de tela", () => {
    const achados: string[] = [];
    for (const arquivo of PASTAS.flatMap(arquivos)) {
      const fonte = readFileSync(arquivo, "utf8");
      for (const m of fonte.matchAll(LARGURA_FIXA)) {
        if (Number(m[2]) >= 300) achados.push(`${arquivo}: ${m[1]}`);
      }
    }
    expect(achados).toEqual([]);
  });

  it("o cartão do link público do painel só tem largura mínima do md para cima", () => {
    const fonte = readFileSync(`${PASTA}/index.tsx`, "utf8");
    expect(fonte).toContain("md:min-w-[300px]");
  });

  it("o WhatsApp não soma recuo próprio ao do layout no celular", () => {
    const fonte = readFileSync(`${PASTA}/whatsapp.tsx`, "utf8");
    // o recuo próprio só vale do md para cima (no celular, o do layout basta)
    expect(fonte).toMatch(/max-w-7xl mx-auto md:p-\d/);
    expect(fonte).not.toMatch(/max-w-7xl mx-auto p-\d/);
  });

  it("o nome da instância do WhatsApp quebra linha", () => {
    const fonte = readFileSync("src/components/admin/EvolutionConnector.tsx", "utf8");
    expect(fonte).toContain('<code className="font-mono break-all">{instanceName}</code>');
  });

  it.each(["profissionais", "servicos", "comandas"])(
    "%s: a grade tem coluna mínima zero (nome comprido não alarga os cartões)",
    (tela) => {
      const fonte = readFileSync(`${PASTA}/${tela}.tsx`, "utf8");
      expect(fonte).toMatch(/grid grid-cols-1 gap-4 md:grid-cols-/);
    },
  );

  it("sobra espaço no fim da página para o botão flutuante não cobrir o último item", () => {
    const fonte = readFileSync(`${PASTA}/route.tsx`, "utf8");
    expect(fonte).toContain("p-4 pb-24 md:p-6");
  });
});
