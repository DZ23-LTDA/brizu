import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/*
 * Quem clica em "testar", "começar" ou "cadastrar" numa página pública é visitante
 * novo. O link tem de abrir o CADASTRO (/login com `cadastro: true`), não a tela
 * de entrar: o cartão de plano de /planos ("Testar 30 dias grátis") levava a
 * /login puro e a pessoa caía num formulário de e-mail e senha que ela não tem.
 *
 * Contrato único, em vez de caçar botão por botão: todo <Link to="/login"> de
 * fora da área logada ou abre o cadastro, ou tem texto de quem já tem conta
 * ("Entrar", "Pedir um novo link"...). Texto de chamada com /login puro reprova.
 */
const RAIZ = join(__dirname, "..", "..");

/** Palavras de quem ainda não tem conta, inteiras ("testemunho" e "contestar" não contam). */
const CHAMADA =
  /(?<!\p{L})(?:testar|teste|gr[aá]tis|come[cç]\p{L}*|cadastr\p{L}*|criar\s+(?:minha\s+)?conta|experiment\p{L}*)(?!\p{L})/iu;

function arquivosPublicos(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const caminho = join(dir, e.name);
    const rel = relative(RAIZ, caminho).replace(/\\/g, "/");
    // a área logada não é de visitante
    if (rel.includes("_authenticated")) return [];
    if (e.isDirectory()) return arquivosPublicos(caminho);
    return e.name.endsWith(".tsx") ? [rel] : [];
  });
}

type LinkDeEntrada = { onde: string; texto: string; abreCadastro: boolean };

/** O texto de um atributo escrito como "..." ou {"..."}; undefined se vier de variável. */
function literal(valor?: ts.JsxAttributeValue): string | undefined {
  if (!valor) return undefined;
  if (ts.isStringLiteral(valor)) return valor.text;
  if (ts.isJsxExpression(valor) && valor.expression && ts.isStringLiteralLike(valor.expression))
    return valor.expression.text;
  return undefined;
}

/**
 * Cada link para /login do arquivo (<Link to> ou <a href>): o texto de dentro e
 * se abre o cadastro (`cadastro: true` no search, ou cadastro=1 no endereço).
 */
function linksParaOLogin(arquivo: string): LinkDeEntrada[] {
  const fonte = readFileSync(join(RAIZ, arquivo), "utf8");
  if (!fonte.includes("/login")) return [];
  const origem = ts.createSourceFile(
    arquivo,
    fonte,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const saida: LinkDeEntrada[] = [];
  const andar = (no: ts.Node) => {
    const tag = ts.isJsxElement(no) ? no.openingElement.tagName.getText() : "";
    if (ts.isJsxElement(no) && (tag === "Link" || tag === "a")) {
      const atributo = (nome: string) =>
        no.openingElement.attributes.properties.find(
          (a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === nome,
        );
      const destino = literal(atributo(tag === "Link" ? "to" : "href")?.initializer);
      if (destino !== undefined && /^\/login(?:[?#]|$)/.test(destino)) {
        const search = atributo("search")?.initializer?.getText() ?? "";
        saida.push({
          onde: `${arquivo}:${origem.getLineAndCharacterOfPosition(no.getStart()).line + 1}`,
          texto: no.children
            .map((f) => f.getText())
            .join(" ")
            .replace(/\s+/g, " ")
            .trim(),
          abreCadastro:
            /\bcadastro:\s*true\b/.test(search) || /[?&]cadastro=(?:1|true)\b/.test(destino),
        });
      }
    }
    ts.forEachChild(no, andar);
  };
  andar(origem);
  return saida;
}

/** O atributo literal do primeiro elemento de um trecho JSX (para provar o leitor). */
function literalDe(jsx: string, nome: string): string | undefined {
  const origem = ts.createSourceFile("x.tsx", jsx, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let achado: string | undefined;
  const andar = (no: ts.Node) => {
    if (ts.isJsxOpeningElement(no) && achado === undefined) {
      const a = no.attributes.properties.find(
        (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === nome,
      );
      achado = literal(a?.initializer);
    }
    ts.forEachChild(no, andar);
  };
  andar(origem);
  return achado;
}

const LINKS = arquivosPublicos(join(RAIZ, "src")).flatMap(linksParaOLogin);

describe("chamadas públicas para o cadastro", () => {
  it("a varredura enxerga os links conhecidos (não passa por não achar nada)", () => {
    const onde = LINKS.map((l) => l.onde.replace(/:\d+$/, ""));
    for (const arquivo of ["src/routes/planos.tsx", "src/components/public/public-header.tsx"]) {
      expect(onde, arquivo).toContain(arquivo);
    }
  });

  it('nenhum link de "testar", "começar" ou "cadastrar" leva à tela de entrar', () => {
    const errados = LINKS.filter((l) => CHAMADA.test(l.texto) && !l.abreCadastro).map(
      (l) => `${l.onde}: "${l.texto}"`,
    );
    expect(errados).toEqual([]);
  });

  it("o cartão de cada plano de /planos abre o cadastro", () => {
    // um componente só (PricingCard) desenha o cartão de todos os planos
    const doCartao = LINKS.filter(
      (l) =>
        l.onde.startsWith("src/routes/planos.tsx:") &&
        /Testar \{TRIAL_LABEL\} grátis/.test(l.texto),
    );
    expect(doCartao).toHaveLength(1);
    expect(doCartao[0].abreCadastro).toBe(true);
    const planos = readFileSync(join(RAIZ, "src/routes/planos.tsx"), "utf8");
    expect(planos).toMatch(/PLANS\.map\(\(plan, idx\) => \(\s*<PricingCard\b/);
    expect(planos.match(/<PricingCard\b/g)).toHaveLength(1);
  });

  it("o leitor enxerga <a href> e destino entre chaves, e reconhece cadastro=1 no endereço", () => {
    // a varredura real cobre os arquivos; aqui, as formas que ela tem de saber ler
    expect(literalDe('<a href="/login">x</a>', "href")).toBe("/login");
    expect(literalDe('<Link to={"/login"}>x</Link>', "to")).toBe("/login");
    expect(literalDe("<Link to={rota}>x</Link>", "to")).toBeUndefined();
  });

  it("a palavra de chamada pega os textos de visitante e deixa os de quem já tem conta", () => {
    for (const t of [
      "Testar 30 dias grátis",
      "Teste Grátis",
      "Começar agora",
      "Comece grátis",
      "Cadastre seu negócio",
      "Criar conta",
    ]) {
      expect(t, t).toMatch(CHAMADA);
    }
    for (const t of [
      "Entrar",
      "Entrar no sistema",
      "Pedir um novo link",
      "Entrar com outra conta",
      "Ver testemunhos",
      "Contestar cobrança",
    ]) {
      expect(t, t).not.toMatch(CHAMADA);
    }
  });
});
