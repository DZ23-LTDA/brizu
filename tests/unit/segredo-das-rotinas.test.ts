import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";

const SEGREDO = "segredo-do-cron-com-mais-de-32-caracteres";

function pedido(cabecalhos: Record<string, string>): Request {
  return new Request("https://brizu.test/api/rotina", { method: "POST", headers: cabecalhos });
}

// Observação: o próprio Headers do fetch corta os espaços das pontas do valor
// recebido; por isso os casos de espaço olham o segredo CONFIGURADO e o espaço
// entre "Bearer" e o segredo.

describe("conferirSegredoDoPedido", () => {
  it("segredo configurado vazio ou ausente: sem_segredo, nunca ok", () => {
    const r = pedido({ "x-cron-secret": "" });
    expect(conferirSegredoDoPedido(r, "x-cron-secret", undefined)).toBe("sem_segredo");
    expect(conferirSegredoDoPedido(r, "x-cron-secret", "")).toBe("sem_segredo");
    // só espaços: sem aparar continua sendo um segredo (que nenhum cabeçalho alcança)
    expect(conferirSegredoDoPedido(r, "x-cron-secret", "   ")).toBe("recusado");
    expect(conferirSegredoDoPedido(r, "x-cron-secret", "   ", { aparar: true })).toBe(
      "sem_segredo",
    );
  });

  it("x-cron-secret certo confere; errado, ausente ou com um byte a mais é recusado", () => {
    expect(
      conferirSegredoDoPedido(pedido({ "x-cron-secret": SEGREDO }), "x-cron-secret", SEGREDO),
    ).toBe("ok");
    expect(
      conferirSegredoDoPedido(pedido({ "x-cron-secret": `${SEGREDO}x` }), "x-cron-secret", SEGREDO),
    ).toBe("recusado");
    expect(conferirSegredoDoPedido(pedido({}), "x-cron-secret", SEGREDO)).toBe("recusado");
  });

  it("authorization: só Bearer, a menos que a rota aceite o segredo puro", () => {
    const comBearer = pedido({ authorization: `Bearer ${SEGREDO}` });
    const puro = pedido({ authorization: SEGREDO });
    expect(conferirSegredoDoPedido(comBearer, "authorization", SEGREDO)).toBe("ok");
    expect(conferirSegredoDoPedido(puro, "authorization", SEGREDO)).toBe("recusado");
    expect(conferirSegredoDoPedido(puro, "authorization", SEGREDO, { aceitaSemBearer: true })).toBe(
      "ok",
    );
    expect(
      conferirSegredoDoPedido(pedido({ authorization: "Basic abc" }), "authorization", SEGREDO),
    ).toBe("recusado");
    expect(
      conferirSegredoDoPedido(pedido({ authorization: "Bearer " }), "authorization", SEGREDO),
    ).toBe("recusado");
  });

  it("senaoAuthorization (whatsapp-inbound): x-api-key manda; sem ele, o Authorization", () => {
    const o = { senaoAuthorization: true };
    const conferir = (c: Record<string, string>) =>
      conferirSegredoDoPedido(pedido(c), "x-api-key", SEGREDO, o);
    expect(conferir({ "x-api-key": SEGREDO })).toBe("ok");
    expect(conferir({ authorization: `Bearer ${SEGREDO}` })).toBe("ok");
    expect(conferir({ authorization: `bearer  ${SEGREDO}` })).toBe("ok");
    expect(conferir({ authorization: SEGREDO })).toBe("ok");
    // x-api-key errado não é salvo por um Authorization certo
    expect(conferir({ "x-api-key": "errado", authorization: `Bearer ${SEGREDO}` })).toBe(
      "recusado",
    );
    expect(conferir({})).toBe("recusado");
  });

  it("o segredo de um cabeçalho não vale em outro", () => {
    expect(
      conferirSegredoDoPedido(pedido({ "x-cron-secret": SEGREDO }), "x-diag-key", SEGREDO),
    ).toBe("recusado");
  });
});

describe("política de cada rota: o padrão é byte a byte; as opções só reproduzem o que já valia", () => {
  const auth = (v: string) => pedido({ authorization: v });

  it("padrão (outbox-process e rotas sem aparar): Bearer com um espaço só, nada aparado", () => {
    expect(conferirSegredoDoPedido(auth(`Bearer ${SEGREDO}`), "authorization", SEGREDO)).toBe("ok");
    expect(conferirSegredoDoPedido(auth(`Bearer\t${SEGREDO}`), "authorization", SEGREDO)).toBe(
      "recusado",
    );
    expect(conferirSegredoDoPedido(auth(`Bearer  ${SEGREDO}`), "authorization", SEGREDO)).toBe(
      "recusado",
    );
    expect(conferirSegredoDoPedido(auth(`bearer ${SEGREDO}`), "authorization", SEGREDO)).toBe(
      "recusado",
    );
    // segredo configurado com espaço no fim não autentica o cabeçalho sem ele
    expect(
      conferirSegredoDoPedido(pedido({ "x-cron-secret": SEGREDO }), "x-cron-secret", `${SEGREDO} `),
    ).toBe("recusado");
  });

  it("aparar (rotas que já aparavam): espaço do configurado e depois do Bearer não contam", () => {
    const o = { aparar: true };
    expect(
      conferirSegredoDoPedido(auth(`Bearer  ${SEGREDO}`), "authorization", `${SEGREDO}\n`, o),
    ).toBe("ok");
    expect(
      conferirSegredoDoPedido(
        pedido({ "x-cron-secret": SEGREDO }),
        "x-cron-secret",
        ` ${SEGREDO} `,
        o,
      ),
    ).toBe("ok");
    expect(conferirSegredoDoPedido(auth(`Bearer\t${SEGREDO}`), "authorization", SEGREDO, o)).toBe(
      "recusado",
    );
  });

  it("aceitaSemBearer: o cabeçalho inteiro pode ser o segredo, mas Bearer continua valendo", () => {
    const o = { aceitaSemBearer: true, aparar: true };
    expect(conferirSegredoDoPedido(auth(SEGREDO), "authorization", SEGREDO, o)).toBe("ok");
    expect(conferirSegredoDoPedido(auth(`Bearer ${SEGREDO}`), "authorization", SEGREDO, o)).toBe(
      "ok",
    );
    expect(conferirSegredoDoPedido(auth("Bearer outro"), "authorization", SEGREDO, o)).toBe(
      "recusado",
    );
  });

  it("ocultarTamanho (faltas-conferencia): confere pelo resumo, com o mesmo resultado", () => {
    const o = { ocultarTamanho: true };
    const r = (v: string) => pedido({ "x-cron-secret": v });
    expect(conferirSegredoDoPedido(r(SEGREDO), "x-cron-secret", SEGREDO, o)).toBe("ok");
    expect(conferirSegredoDoPedido(r("curto"), "x-cron-secret", SEGREDO, o)).toBe("recusado");
    expect(conferirSegredoDoPedido(r(SEGREDO), "x-cron-secret", `${SEGREDO} `, o)).toBe("recusado");
  });
});

/** Leitura de um segredo do ambiente: process.env.ALGO_SECRET, _TOKEN ou _KEY. */
const NOME_DE_SEGREDO = /(SECRET|TOKEN|KEY)/;

/** Nome de propriedade como escrito, sem aspas ("headers", 'headers', headers). */
function nomeDaPropriedade(n: ts.Node): string {
  return ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isIdentifier(n)
    ? n.text
    : n.getText();
}

/** O nó é a própria expressão `process.env`. */
function ehProcessEnv(n: ts.Node): n is ts.PropertyAccessExpression {
  return (
    ts.isPropertyAccessExpression(n) &&
    ts.isIdentifier(n.expression) &&
    n.expression.text === "process" &&
    n.name.text === "env"
  );
}

/** `process.env` usado só como `process.env.NOME` ou `process.env["NOME"]` (literal). */
function acessoDireto(n: ts.PropertyAccessExpression): boolean {
  const pai = n.parent;
  if (ts.isPropertyAccessExpression(pai) && pai.expression === n) return true;
  return (
    ts.isElementAccessExpression(pai) &&
    pai.expression === n &&
    (ts.isStringLiteral(pai.argumentExpression) ||
      ts.isNoSubstitutionTemplateLiteral(pai.argumentExpression))
  );
}

/**
 * Leitura de segredo pelo esquema do ambiente (A4 em diante): a chamada
 * `lerAmbiente("ALGO_SECRET")` vale como `process.env.ALGO_SECRET`. Argumento que
 * não é texto fixo conta como segredo (não dá para saber qual nome é).
 */
function lerAmbienteDeSegredo(n: ts.Node): boolean {
  if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return false;
  if (n.expression.text !== "lerAmbiente") return false;
  const arg = n.arguments[0];
  if (!arg) return false;
  return !(ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))
    ? true
    : NOME_DE_SEGREDO.test(arg.text);
}

/** Importa de "process" ou "node:process" (env por import, sem escrever process.env). */
function importaDoProcess(n: ts.Node): boolean {
  return (
    ts.isImportDeclaration(n) &&
    ts.isStringLiteral(n.moduleSpecifier) &&
    /^(node:)?process$/.test(n.moduleSpecifier.text)
  );
}

/** O identificador global `process` aparece de outro jeito que não `process.env` (apelido). */
function processSolto(n: ts.Node): boolean {
  if (!ts.isIdentifier(n) || n.text !== "process") return false;
  const pai = n.parent;
  return !(ts.isPropertyAccessExpression(pai) && pai.expression === n && pai.name.text === "env");
}

/**
 * O arquivo lê algum segredo do ambiente, por qualquer forma (direta,
 * desestruturação, apelido ou índice calculado): é o que coloca a rota na regra.
 */
function leSegredoDoAmbiente(src: string): boolean {
  const arquivo = ts.createSourceFile("rota.ts", src, ts.ScriptTarget.Latest, true);
  let le = false;
  const visitar = (n: ts.Node) => {
    if (importaDoProcess(n) || processSolto(n) || lerAmbienteDeSegredo(n)) le = true;
    if (ehProcessEnv(n)) {
      const pai = n.parent;
      if (!acessoDireto(n)) le = true;
      else if (ts.isPropertyAccessExpression(pai) && NOME_DE_SEGREDO.test(pai.name.text)) le = true;
      else if (
        ts.isElementAccessExpression(pai) &&
        NOME_DE_SEGREDO.test(nomeDaPropriedade(pai.argumentExpression))
      ) {
        le = true;
      }
    }
    ts.forEachChild(n, visitar);
  };
  visitar(arquivo);
  return le;
}

/**
 * Regra por lista permitida (não por sintaxe proibida, que sempre deixa um
 * caminho de fora): numa rota de rotina,
 *   1. nada acessa `.headers` — quem lê o pedido é o auxiliar;
 *   2. o segredo do ambiente só aparece como argumento de
 *      conferirSegredoDoPedido ou dentro de um `.length` (o mínimo de tamanho
 *      da faltas-conferencia);
 *   3. não há timingSafeEqual na rota.
 * Sem o cabeçalho e sem o segredo, uma comparação à mão não tem com o que
 * comparar.
 */
function comparaAMao(src: string): string[] {
  const achados: string[] = [];
  const arquivo = ts.createSourceFile("rota.ts", src, ts.ScriptTarget.Latest, true);

  const ehSegredoDoAmbiente = (n: ts.Node): boolean => {
    if (lerAmbienteDeSegredo(n)) return true;
    if (ts.isPropertyAccessExpression(n) && n.expression.getText(arquivo) === "process.env") {
      return NOME_DE_SEGREDO.test(n.name.text);
    }
    if (ts.isElementAccessExpression(n) && n.expression.getText(arquivo) === "process.env") {
      const arg = n.argumentExpression;
      return (
        !(ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) ||
        NOME_DE_SEGREDO.test(arg.text)
      );
    }
    return false;
  };

  const usoPermitido = (n: ts.Node): boolean => {
    let filho: ts.Node = n;
    let pai = n.parent;
    while (pai) {
      if (
        ts.isCallExpression(pai) &&
        pai.expression.getText(arquivo) === "conferirSegredoDoPedido" &&
        pai.arguments.some((a) => a === filho)
      ) {
        return true;
      }
      if (
        ts.isPropertyAccessExpression(pai) &&
        pai.name.text === "length" &&
        pai.expression === filho
      ) {
        return true;
      }
      // só atravessa o que não usa o valor: parênteses e o `?? ""` do padrão
      const atravessa =
        ts.isParenthesizedExpression(pai) ||
        (ts.isBinaryExpression(pai) &&
          pai.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
          pai.left === filho);
      if (!atravessa) return false;
      filho = pai;
      pai = pai.parent;
    }
    return false;
  };

  const visitar = (n: ts.Node) => {
    if (ts.isIdentifier(n) && /^timingSafeEqual(Str)?$/.test(n.text)) {
      achados.push("timingSafeEqual na rota");
    }
    if (ts.isPropertyAccessExpression(n) && n.name.text === "headers") {
      achados.push("acessa .headers fora do auxiliar");
    }
    if (ts.isElementAccessExpression(n)) {
      const arg = n.argumentExpression;
      if (!(ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
        // índice calculado sobre o pedido pode esconder "headers"
        if (/\brequest$/.test(n.expression.getText(arquivo))) {
          achados.push("acesso ao pedido por índice calculado");
        }
      } else if (arg.text === "headers") {
        achados.push('acessa ["headers"] fora do auxiliar');
      }
    }
    if (ts.isBindingElement(n) && nomeDaPropriedade(n.propertyName ?? n.name) === "headers") {
      achados.push("desestrutura headers fora do auxiliar");
    }
    if (importaDoProcess(n)) achados.push("importa de process (env sem process.env.NOME)");
    if (processSolto(n)) achados.push("usa process sem ser process.env");
    if (ehProcessEnv(n) && !acessoDireto(n)) {
      achados.push("usa process.env sem ser process.env.NOME (apelido ou desestruturação)");
    }
    if (ehSegredoDoAmbiente(n) && !usoPermitido(n)) {
      achados.push(`lê ${n.getText(arquivo)} fora do auxiliar`);
    }
    ts.forEachChild(n, visitar);
  };
  visitar(arquivo);
  return achados;
}

function arquivosDe(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const caminho = join(dir, e.name).replaceAll("\\", "/");
    if (e.isDirectory()) return arquivosDe(caminho);
    return /\.tsx?$/.test(e.name) ? [caminho] : [];
  });
}

/**
 * Rotas que leem segredo do ambiente e NÃO passam pelo auxiliar, cada uma com o
 * motivo. Qualquer rota nova que leia segredo cai na regra, a menos que entre
 * aqui de propósito.
 */
const FORA_DA_REGRA: Record<string, string> = {
  "src/routes/api/sofia/chat.ts": "lê a chave publicável do Supabase; não autentica pedido",
  "src/routes/api/public/hooks/stripe-connect-webhook.ts":
    "assinatura da Stripe (conferirAssinaturaStripe, A2)",
  "src/routes/api/public/meta-webhook.ts": "assinatura HMAC da Meta sobre o corpo cru",
};

const TODAS = arquivosDe("src/routes").filter((f) => leSegredoDoAmbiente(readFileSync(f, "utf8")));
const ROTAS = TODAS.filter((f) => !(f in FORA_DA_REGRA));

describe("toda rota que lê segredo do ambiente confere pelo auxiliar único", () => {
  it("a busca acha as rotas (o filtro não pode deixar o teste verde sem checar nada)", () => {
    expect(ROTAS.length).toBeGreaterThanOrEqual(19);
  });

  it("a descoberta pega rota que lê segredo sem escrever process.env.NOME", () => {
    expect(leSegredoDoAmbiente("const { CRON_SECRET: s } = process.env;")).toBe(true);
    expect(leSegredoDoAmbiente("const env = process.env; env.X;")).toBe(true);
    expect(leSegredoDoAmbiente('const s = process.env["CRON_SECRET"];')).toBe(true);
    expect(leSegredoDoAmbiente('const s = lerAmbiente("CRON_SECRET");')).toBe(true);
    expect(leSegredoDoAmbiente("const s = lerAmbiente(nome);")).toBe(true);
    expect(leSegredoDoAmbiente('const s = lerAmbiente("BLOG_GENERATION_ENABLED");')).toBe(false);
    expect(leSegredoDoAmbiente("const s = process.env.CRON_SECRET;")).toBe(true);
    expect(
      leSegredoDoAmbiente('import { env } from "node:process"; const s = env.CRON_SECRET;'),
    ).toBe(true);
    expect(leSegredoDoAmbiente('import process from "process"; process.env.X;')).toBe(true);
    expect(leSegredoDoAmbiente("const p = process; p.env.CRON_SECRET;")).toBe(true);
    expect(
      leSegredoDoAmbiente('const ligado = process.env.BLOG_GENERATION_ENABLED === "true";'),
    ).toBe(false);
  });

  it("toda exceção existe e lê mesmo um segredo (lista sem nome velho)", () => {
    for (const f of Object.keys(FORA_DA_REGRA)) expect(TODAS, f).toContain(f);
  });

  it("o detector pega a comparação à mão (mutações que têm de ser apanhadas)", () => {
    const base = readFileSync("src/routes/api/public/hooks/sofia-content.ts", "utf8");
    expect(comparaAMao(base)).toEqual([]);
    // o `if (` da conferência, com ou sem quebra de linha antes do auxiliar
    // (o prettier quebra quando o argumento cresce, ex.: lerAmbiente("CRON_SECRET"))
    const ponto = /\n(\s*)if \(\s*conferirSegredoDoPedido\(/;
    expect(base).toMatch(ponto);
    const antes = (codigo: string) =>
      base.replace(ponto, (achado, recuo: string) => `\n${recuo}${codigo}${achado}`);
    const mutacoes = [
      antes(
        'const expected = process.env.CRON_SECRET; const supplied = request.headers.get (`x-cron-secret`); if (supplied === expected) return new Response("ok");',
      ),
      antes(
        'const expected = process.env.CRON_SECRET; for (const [name, value] of request.headers) { if (name === "x-cron-secret" && value === expected) return new Response("ok"); }',
      ),
      antes("const copia = [...request.headers];"),
      // A6: segredo lido pelo esquema e comparado fora do auxiliar
      antes(
        'const esperado = lerAmbiente("CRON_SECRET"); if (esperado === "x") return new Response("ok");',
      ),
      antes('const h = request["headers"];'),
      antes('const nome = "head" + "ers"; const h = request[nome];'),
      antes("const { headers } = request;"),
      // contraexemplo do Codex (rodada 4): desestruturação com aspas e do process.env
      antes(
        'const { "headers": h } = request; const { CRON_SECRET: expected } = process.env; if (expected && h.get("x-cron-secret") === expected) return new Response("ok");',
      ),
      antes("const env = process.env; if (env.CRON_SECRET === algo) return null;"),
      // contraexemplo do Codex (rodada 5): env importado de node:process
      `import { env } from "node:process";\n${antes('const expected = env.CRON_SECRET; if (!expected || request.headers.get("x-cron-secret") !== expected) return new Response("Unauthorized", { status: 401 });')}`,
      antes("const p = process; if (p.env.CRON_SECRET === algo) return null;"),
      antes('if (process.env["CRON_SECRET"] === algo) return null;'),
      antes("if (process.env.CRON_SECRET?.trim() === algo) return null;"),
      antes("const chave = `x${process.env.CRON_SECRET}`;"),
      `${base}\nimport { timingSafeEqual } from "node:crypto";\n`,
    ];
    for (const m of mutacoes) {
      expect(m).not.toBe(base);
      expect(comparaAMao(m).length, m.slice(0, 80)).toBeGreaterThan(0);
    }
  });

  it.each(ROTAS)("%s", (rota) => {
    const src = readFileSync(rota, "utf8");
    expect(src).toMatch(/conferirSegredoDoPedido\(/);
    expect(comparaAMao(src)).toEqual([]);
  });
});
