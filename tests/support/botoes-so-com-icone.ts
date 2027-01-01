import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

/**
 * Varredura de botões e links cujo único conteúdo é um ícone e que não têm nome
 * acessível (axe: button-name / link-name). O axe só enxerga a tela quando ela tem
 * dado; esta varredura olha o código e pega o defeito mesmo com a tela vazia.
 *
 * Tem nome: aria-label, aria-labelledby, title, ou qualquer filho que não seja
 * ícone (texto, expressão, <span className="sr-only">, outro componente).
 * Elementos com spread de props ({...props}) não são julgados: o nome pode vir de fora.
 */

export const ETIQUETAS_JULGADAS: ReadonlySet<string> = new Set([
  "Button",
  "button",
  "a",
  "Link",
  "Toggle",
  "IconButton",
]);
const ATRIBUTOS_DE_NOME = new Set(["aria-label", "aria-labelledby", "title"]);

export type BotaoSemNome = { arquivo: string; linha: number; etiqueta: string };

function nomeDaEtiqueta(n: ts.JsxTagNameExpression): string {
  return n.getText();
}

function iconesImportados(fonte: ts.SourceFile): Set<string> {
  const nomes = new Set<string>();
  for (const st of fonte.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    if (st.moduleSpecifier.text !== "lucide-react") continue;
    const ligacoes = st.importClause?.namedBindings;
    if (ligacoes && ts.isNamedImports(ligacoes)) {
      for (const el of ligacoes.elements) nomes.add(el.name.text);
    }
  }
  return nomes;
}

function atributos(el: ts.JsxOpeningLikeElement) {
  const nomes = new Set<string>();
  let temSpread = false;
  let asChild = false;
  for (const a of el.attributes.properties) {
    if (ts.isJsxSpreadAttribute(a)) temSpread = true;
    else {
      const n = a.name.getText();
      nomes.add(n);
      if (n === "asChild") asChild = true;
    }
  }
  return { nomes, temSpread, asChild };
}

/** Invólucros sem texto próprio: se só levam ícone, o conjunto continua sendo "só ícone". */
const INVOLUCROS = new Set(["span", "div", "i"]);

function ehIcone(etiqueta: string, icones: Set<string>) {
  return icones.has(etiqueta) || etiqueta === "svg" || /Icon$/.test(etiqueta);
}

/** O filho é só ícone ou enfeite? (<Icone />, <Icone></Icone>, <svg>, aria-hidden, invólucro de ícone, condicional) */
function ehSoIcone(no: ts.Node, icones: Set<string>): boolean {
  if (ts.isParenthesizedExpression(no)) return ehSoIcone(no.expression, icones);
  if (ts.isJsxSelfClosingElement(no)) {
    return ehIcone(nomeDaEtiqueta(no.tagName), icones) || ehEscondido(no);
  }
  if (ts.isJsxElement(no)) {
    if (ehEscondido(no.openingElement)) return true;
    const t = nomeDaEtiqueta(no.openingElement.tagName);
    const filhosSoIcone = no.children.every((c) => ehEspaco(c) || ehSoIcone(c, icones));
    return (ehIcone(t, icones) || INVOLUCROS.has(t)) && filhosSoIcone;
  }
  if (ts.isConditionalExpression(no)) {
    return ehSoIcone(no.whenTrue, icones) && ehSoIcone(no.whenFalse, icones);
  }
  if (
    ts.isBinaryExpression(no) &&
    no.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
  ) {
    return ehSoIcone(no.right, icones);
  }
  if (ts.isJsxExpression(no)) return no.expression ? ehSoIcone(no.expression, icones) : true;
  if (no.kind === ts.SyntaxKind.NullKeyword) return true;
  return false;
}

/** aria-hidden (sem valor ou "true") tira o elemento da árvore de acessibilidade: não dá nome. */
function ehEscondido(el: ts.JsxOpeningLikeElement): boolean {
  return el.attributes.properties.some((a) => {
    if (!ts.isJsxAttribute(a) || a.name.getText() !== "aria-hidden") return false;
    if (!a.initializer) return true;
    const txt = a.initializer.getText().replace(/[{}"'\s]/g, "");
    return txt === "true";
  });
}

function ehEspaco(no: ts.Node): boolean {
  return ts.isJsxText(no) && no.getText().trim() === "";
}

function filhosDe(no: ts.JsxElement | ts.JsxSelfClosingElement): ts.NodeArray<ts.JsxChild> | [] {
  return ts.isJsxElement(no) ? no.children : [];
}

/**
 * Sem nenhuma das etiquetas julgadas aberta, o arquivo não tem o que julgar e nem precisa ser lido pelo
 * compilador. Montado a partir de ETIQUETAS_JULGADAS, para as duas listas nunca divergirem.
 */
const ABRE_ETIQUETA_JULGADA = new RegExp(`<(?:${[...ETIQUETAS_JULGADAS].join("|")})(?![\\w$.:-])`);

export function acharBotoesSemNome(
  arquivo: string,
  codigo: string,
): Array<{ linha: number; etiqueta: string }> {
  if (!ABRE_ETIQUETA_JULGADA.test(codigo)) return [];
  const fonte = ts.createSourceFile(
    arquivo,
    codigo,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const icones = iconesImportados(fonte);
  const achados: Array<{ linha: number; etiqueta: string }> = [];

  function visitar(no: ts.Node, nomeDoPai: boolean) {
    let herdaNome = false;
    if (ts.isJsxElement(no) || ts.isJsxSelfClosingElement(no)) {
      const abertura = ts.isJsxElement(no) ? no.openingElement : no;
      const etiqueta = nomeDaEtiqueta(abertura.tagName);
      const { nomes, temSpread, asChild } = atributos(abertura);
      const temNome = [...nomes].some((n) => ATRIBUTOS_DE_NOME.has(n)) || nomeDoPai;
      const filhos = filhosDe(no).filter((c) => !ehEspaco(c));

      if (ETIQUETAS_JULGADAS.has(etiqueta) && !asChild && !temSpread && !temNome) {
        // sem filhos nenhum também é botão sem nome; <a> sem filho não entra (âncora).
        const soIcone = filhos.length > 0 && filhos.every((c) => ehSoIcone(c, icones));
        const vazio = filhos.length === 0 && etiqueta !== "a" && etiqueta !== "Link";
        if (soIcone || vazio) {
          const { line } = fonte.getLineAndCharacterOfPosition(abertura.getStart());
          achados.push({ linha: line + 1, etiqueta });
        }
      }
      // <Button asChild><a …/></Button>: o nome pode estar no Button ou no <a>.
      herdaNome = asChild && [...nomes].some((n) => ATRIBUTOS_DE_NOME.has(n));
    }
    ts.forEachChild(no, (f) => visitar(f, herdaNome));
  }
  visitar(fonte, false);
  return achados;
}

/** Pastas de outra sessão (visual): a varredura não as julga aqui. */
export const PASTAS_FORA = ["src/components/agenda/", "src/components/horario/"];

function listar(dir: string, saida: string[]) {
  for (const nome of readdirSync(dir)) {
    const cheio = path.join(dir, nome);
    if (statSync(cheio).isDirectory()) listar(cheio, saida);
    else if (cheio.endsWith(".tsx")) saida.push(cheio);
  }
}

export function varrerSrc(raiz: string): BotaoSemNome[] {
  const arquivos: string[] = [];
  listar(path.join(raiz, "src"), arquivos);
  const saida: BotaoSemNome[] = [];
  for (const abs of arquivos) {
    const rel = path.relative(raiz, abs).split(path.sep).join("/");
    if (PASTAS_FORA.some((p) => rel.startsWith(p))) continue;
    for (const a of acharBotoesSemNome(rel, readFileSync(abs, "utf8"))) {
      saida.push({ arquivo: rel, ...a });
    }
  }
  return saida;
}
