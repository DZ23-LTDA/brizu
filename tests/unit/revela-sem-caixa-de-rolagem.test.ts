import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// .revela e .revela-titulo usam animation-timeline: view(), que mede contra o ancestral rolável mais
// próximo. overflow hidden/auto/scroll cria esse ancestral sem rolagem vertical: a animação congela
// no meio e o título fica cortado. Use overflow-clip para só recortar.
const CRIA_ROLAGEM = /(^|[\s"'`:])overflow-(x-|y-)?(hidden|auto|scroll)\b/;
const REVELA = /(^|[\s"'`])revela(-titulo)?([\s"'`]|$)/;

function classesDe(no: ts.JsxOpeningElement | ts.JsxSelfClosingElement): string {
  const attr = no.attributes.properties.find(
    (p) => ts.isJsxAttribute(p) && p.name.getText() === "className",
  );
  return attr?.getText().replace(/^className=/, "") ?? "";
}

function presos(arquivo: string, codigo: string): string[] {
  const fonte = ts.createSourceFile(arquivo, codigo, ts.ScriptTarget.Latest, true);
  const falhas: string[] = [];
  const andar = (no: ts.Node, preso: boolean) => {
    let dentro = preso;
    const abertura = ts.isJsxElement(no)
      ? no.openingElement
      : ts.isJsxSelfClosingElement(no)
        ? no
        : undefined;
    if (abertura) {
      const classes = classesDe(abertura);
      if (preso && REVELA.test(classes)) {
        const { line } = fonte.getLineAndCharacterOfPosition(abertura.getStart());
        falhas.push(`${arquivo}:${line + 1}`);
      }
      dentro = preso || CRIA_ROLAGEM.test(classes);
    }
    ts.forEachChild(no, (filho) => andar(filho, dentro));
  };
  andar(fonte, false);
  return falhas;
}

describe("revelação por rolagem", () => {
  it("o verificador enxerga o elemento preso e libera overflow-clip", () => {
    const preso = '<section className="overflow-hidden"><h2 className="revela-titulo" /></section>';
    const livre = '<section className="overflow-clip"><h2 className="revela-titulo" /></section>';
    expect(presos("a.tsx", preso)).toEqual(["a.tsx:1"]);
    expect(presos("a.tsx", livre)).toEqual([]);
  });

  it("nenhum elemento revelado fica dentro de uma caixa de rolagem", () => {
    const arquivos = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((a) => a.endsWith(".tsx"))
      .map((a) => join("src", a));
    expect(arquivos.length).toBeGreaterThan(50);
    expect(arquivos.flatMap((a) => presos(a, readFileSync(a, "utf8")))).toEqual([]);
    // lê e analisa todo o src: passa dos 5 s padrão com a suíte inteira em paralelo
  }, 30_000);
});
