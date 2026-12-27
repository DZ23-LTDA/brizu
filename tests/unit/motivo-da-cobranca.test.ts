import { readFileSync, readdirSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  COBRANCA_NAO_CONCLUIDA,
  FRASE_DO_MOTIVO,
  STRIPE_FORA_DO_AR,
  STRIPE_RECUSOU_O_PEDIDO,
  motivoDaCobranca,
} from "@/lib/financeiro/motivo-da-cobranca";

describe("motivo da cobrança na tela de proteção", () => {
  it.each([
    "Your card was declined.",
    "No such customer: 'cus_123'",
    'null value in column "x" violates not-null constraint',
    "Maria Souza",
    "",
  ])("%j não é nosso: frase geral, sem repetir o texto", (texto) => {
    expect(motivoDaCobranca(texto)).toBe(COBRANCA_NAO_CONCLUIDA);
  });

  it("texto cru colado a uma marca nossa também não aparece", () => {
    for (const marca of [
      "conferência falhou em 2026-12-25T10:00:00Z",
      "revisão manual da receita",
    ]) {
      const lido = motivoDaCobranca(`${marca}: No such customer: Maria Souza`);
      expect(lido).not.toMatch(/No such|Maria/);
      expect(lido).toMatch(/avise o suporte/i);
    }
  });

  it.each([...Object.values(FRASE_DO_MOTIVO), STRIPE_FORA_DO_AR, STRIPE_RECUSOU_O_PEDIDO])(
    "recusa da Stripe já traduzida segue igual: %s",
    (frase) => {
      expect(motivoDaCobranca(frase)).toBe(frase);
      expect(motivoDaCobranca(`não deu para conferir o cartão: ${frase}`)).toBe(frase);
    },
  );

  it("duas marcas: as duas frases, com os códigos para achar na Stripe", () => {
    expect(
      motivoDaCobranca(
        "receita a lançar no razão (pi_1) | revisão manual: segunda cobrança pi_2 confirmada além de pi_1; estornar a sobra e conferir manualmente",
      ),
    ).toBe(
      "A cobrança entrou. O lançamento no financeiro sai sozinho. Há mais de uma cobrança para esta falta. Devolva na Stripe a que está sobrando. Na Stripe: pi_1, pi_2.",
    );
  });

  it("nada cobrado diz que pode tentar de novo; sem certeza, manda conferir antes", () => {
    expect(
      motivoDaCobranca(
        "conferido na Stripe em 2026-12-25: tentativa recusada (pi_1=canceled); nada cobrado",
      ),
    ).toBe("Nada foi cobrado. Pode tentar cobrar de novo. Na Stripe: pi_1.");
    expect(
      motivoDaCobranca("cobrado na Stripe (status=succeeded); gravação falhou: conferir"),
    ).toMatch(/Confira na Stripe antes de cobrar de novo/);
  });

  // toda marca escrita no código tem frase: marca nova sem frase, em qualquer arquivo, reprova aqui
  it("nenhuma marca gravada pelo Brizu cai na frase geral", () => {
    const marcas = readdirSync("src", { recursive: true, encoding: "utf8" })
      .map((f) => `src/${f.replaceAll("\\", "/")}`)
      .filter((f) => /\.tsx?$/.test(f) && f !== "src/integrations/supabase/types.ts")
      .map((f) => ({ f, fonte: readFileSync(f, "utf8") }))
      .filter(({ fonte }) => fonte.includes("stripe_error"))
      .flatMap(({ f, fonte }) => marcasGravadas(f, fonte));
    expect(marcas.length).toBeGreaterThan(20);
    expect(marcas.filter((m) => motivoDaCobranca(m) === COBRANCA_NAO_CONCLUIDA)).toEqual([]);
  });

  it.each([
    ["texto", 'x({ stripe_error: "marca nova" })'],
    ["variável", 'const motivo = "marca nova"; x({ stripe_error: motivo })'],
    ["nome curto", 'const stripe_error = "marca nova"; x({ stripe_error })'],
    ["parâmetro", 'const f = (motivo: string) => x({ stripe_error: motivo }); f("marca nova")'],
    ["alternativa", 'x({ stripe_error: ok ? null : (linha.stripe_error ?? "marca nova") })'],
    ["atribuição", 'linha.stripe_error = "marca nova"'],
    [
      "o nome vale onde foi declarado",
      '{ const motivo = "outra"; } const motivo = "marca nova"; x({ stripe_error: motivo })',
    ],
  ])("a leitura do código acha a marca nova: %s", (_forma, fonte) => {
    expect(marcasGravadas("x.ts", fonte)).toEqual(["marca nova"]);
  });

  // o que a leitura não sabe seguir volta como veio, não tem frase e reprova
  it.each([
    ["função", "x({ stripe_error: outraCoisa(e) })", "outraCoisa(e)"],
    ["variável que muda", 'let m = "valor zero"; m = "nova"; x({ stripe_error: m })', "m"],
    ["função que chama a si mesma", "function f(m: string) { x({ stripe_error: m }); f(m); }", "m"],
    [
      "chave calculada",
      'x({ [["stripe", "error"].join("_")]: "nova" })',
      '["stripe", "error"].join("_")',
    ],
    ["chave calculada na atribuição", 'linha[campo] = "nova"', "campo"],
    ["chave entre colchetes", 'linha["stripe_error"] = "nova"', "stripe_error"],
    ["nome passado adiante", 'gravar("stripe_error", "nova")', "stripe_error"],
  ])("o que não dá para seguir reprova: %s", (_forma, fonte, volta) => {
    expect(marcasGravadas("x.ts", fonte)).toEqual([volta]);
    expect(motivoDaCobranca(volta)).toBe(COBRANCA_NAO_CONCLUIDA);
  });

  it("limpar a marca ou só consultar não é marca nova", () => {
    expect(
      marcasGravadas(
        "x.ts",
        'x({ stripe_error: null, charge_status: "pending" }).eq("stripe_error", marca).select("id, stripe_error")',
      ),
    ).toEqual([]);
  });

  it("migração só limpa a marca: para gravar uma, dê a frase e inclua a leitura aqui", () => {
    const pasta = "supabase/migrations";
    const gravam = readdirSync(pasta)
      .filter((f) => f.endsWith(".sql"))
      .filter((f) => migracaoGravaMarca(readFileSync(`${pasta}/${f}`, "utf8")));
    expect(gravam).toEqual([]);
    expect(migracaoGravaMarca("UPDATE t SET a = 1, stripe_error = 'nova'")).toBe(true);
    expect(migracaoGravaMarca("INSERT INTO t (id, stripe_error) VALUES (1, 'nova')")).toBe(true);
    expect(migracaoGravaMarca("-- stripe_error = 'nova'\nSET stripe_error = NULL")).toBe(false);
  });
});

function migracaoGravaMarca(sql: string): boolean {
  const codigo = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, "");
  return (
    /\bstripe_error\s*:?=(?!\s*NULL\b)/i.test(codigo) ||
    /\bINSERT\s+INTO\s+[\w.]+(?:\s+AS\s+\w+)?\s*\([^)]*\bstripe_error\b/i.test(codigo)
  );
}

/** Os textos que um arquivo pode gravar em `stripe_error`; a parte variável vira "x". O que não der para seguir também volta. */
function marcasGravadas(arquivo: string, fonte: string): string[] {
  const raiz = ts.createSourceFile(arquivo, fonte, ts.ScriptTarget.Latest, true);
  const nos: ts.Node[] = [];
  const visita = (no: ts.Node) => {
    nos.push(no);
    no.forEachChild(visita);
  };
  visita(raiz);

  const seguidos = new Set<ts.Node>();
  const textos = (e: ts.Expression): string[] => {
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) return textos(e.expression);
    if (ts.isStringLiteralLike(e)) return [e.text];
    if (e.kind === ts.SyntaxKind.NullKeyword) return [];
    if (ts.isConditionalExpression(e)) return [...textos(e.whenTrue), ...textos(e.whenFalse)];
    if (ts.isBinaryExpression(e) && /^(?:\?\?|\|\|)$/.test(e.operatorToken.getText())) {
      return [...textos(e.left), ...textos(e.right)];
    }
    if (ts.isTemplateExpression(e)) {
      const partes = e.templateSpans;
      // só junta marcas: "${a} | ${b}"
      if (![e.head, ...partes.map((p) => p.literal)].some((p) => /\p{L}/u.test(p.text))) {
        return partes.flatMap((p) => textos(p.expression));
      }
      const valor = (p: ts.Expression) =>
        /^getStripeErrorMessage\(/.test(p.getText()) ? STRIPE_FORA_DO_AR : "x";
      return [e.head.text + partes.map((p) => valor(p.expression) + p.literal.text).join("")];
    }
    // já traduzido, ou a marca que já estava gravada (inteira ou sem um pedaço)
    if (ts.isCallExpression(e)) {
      const nome = e.expression.getText();
      if (nome === "getStripeErrorMessage") return [STRIPE_FORA_DO_AR];
      if (nome === "marcaDeLiberacao" || nome === "restoDepoisDaReceita") return [];
      if (nome === "marcaReceitaALancar") return ["receita a lançar no razão (x)"];
    }
    if (ts.isPropertyAccessExpression(e) && e.name.text === "stripe_error") return [];
    if (ts.isIdentifier(e)) {
      const dono = declaracao(e);
      if (dono && !seguidos.has(dono)) {
        seguidos.add(dono);
        const origens = origensDe(dono).flatMap(textos);
        seguidos.delete(dono);
        if (origens.length) return origens;
      }
    }
    return [e.getText()];
  };
  // a declaração que vale para este uso do nome: a do bloco mais próximo
  const declaracao = (uso: ts.Identifier) =>
    nos
      .filter((no) => ts.isVariableDeclaration(no) || ts.isParameter(no))
      .filter((no) => no.name.getText() === uso.text)
      .map((no) => ({
        no,
        bloco: ts.isParameter(no)
          ? no.parent
          : ts.findAncestor(no, (p) => ts.isBlock(p) || ts.isSourceFile(p))!,
      }))
      .filter(({ bloco }) => bloco.pos <= uso.pos && uso.end <= bloco.end)
      .sort((a, b) => b.bloco.pos - a.bloco.pos)[0]?.no;
  // de onde vem o nome: a constante, ou o que cada chamada passa no parâmetro
  const origensDe = (no: ts.VariableDeclaration | ts.ParameterDeclaration): ts.Expression[] => {
    if (ts.isVariableDeclaration(no)) {
      const naoMuda = ts.getCombinedNodeFlags(no) & ts.NodeFlags.Const;
      return naoMuda && no.initializer ? [no.initializer] : [];
    }
    const funcao = no.parent;
    const dona = ts.isFunctionDeclaration(funcao) ? funcao : funcao.parent;
    const chamada = (dona as ts.NamedDeclaration).name?.getText();
    return nos.flatMap((c) =>
      chamada && ts.isCallExpression(c) && c.expression.getText() === chamada
        ? (c.arguments[funcao.parameters.indexOf(no)] ?? [])
        : [],
    );
  };

  return nos.flatMap((no) => {
    if (ts.isPropertyAssignment(no) && /^["']?stripe_error["']?$/.test(no.name.getText())) {
      return textos(no.initializer);
    }
    if (ts.isShorthandPropertyAssignment(no) && no.name.text === "stripe_error") {
      return textos(no.name);
    }
    if (
      ts.isBinaryExpression(no) &&
      no.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(no.left) &&
      no.left.name.text === "stripe_error"
    ) {
      return textos(no.right);
    }
    // chave calculada, num arquivo que mexe com a marca, pode ser a marca
    const chaveCalculada = ts.isComputedPropertyName(no)
      ? no.expression
      : ts.isBinaryExpression(no) &&
          no.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isElementAccessExpression(no.left)
        ? no.left.argumentExpression
        : null;
    if (chaveCalculada && !ts.isLiteralExpression(chaveCalculada))
      return [chaveCalculada.getText()];
    // o nome solto só pode ser filtro de consulta; em outro lugar, pode ser uma gravação que não sabemos ler
    if (ts.isStringLiteralLike(no) && no.text === "stripe_error") {
      const pai = no.parent;
      const chave = ts.isPropertyAssignment(pai) && pai.name === no;
      const filtro =
        ts.isCallExpression(pai) &&
        /\.(?:eq|neq|is|like|not|select)$/.test(pai.expression.getText());
      return chave || filtro ? [] : [no.text];
    }
    return [];
  });
}
