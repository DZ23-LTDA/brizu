/**
 * R64, A1 (migração 20261124003331): authenticated só altera em shops as colunas do GRANT. Aqui a lista do banco é
 * comparada com o que as telas gravam com a sessão da pessoa: coluna nova numa tela sem entrar no GRANT (ou coluna
 * liberada que nenhuma tela grava) reprova aqui, e não calada na mão da dona.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const migracoes = readdirSync("supabase/migrations")
  .filter((f) => f.endsWith(".sql"))
  .sort();

function liberadasNoBanco(): string[] {
  const grants = migracoes.flatMap((f) => [
    ...readFileSync(join("supabase/migrations", f), "utf8").matchAll(
      /GRANT UPDATE \(([^)]*)\) ON (?:TABLE )?public\.shops TO authenticated;/g,
    ),
  ]);
  return grants
    .flatMap((m) => m[1]!.split(","))
    .map((c) => c.trim())
    .sort();
}

type Gravacao = { onde: string; cliente: string; colunas: string[] };

/** Colunas de um objeto literal, seguindo spread condicional e variável declarada no mesmo arquivo. */
function colunasDe(no: ts.Expression, fonte: ts.SourceFile): string[] {
  if (ts.isAsExpression(no) || ts.isParenthesizedExpression(no))
    return colunasDe(no.expression, fonte);
  if (ts.isConditionalExpression(no))
    return [...colunasDe(no.whenTrue, fonte), ...colunasDe(no.whenFalse, fonte)];
  if (ts.isObjectLiteralExpression(no))
    return no.properties.flatMap((p) => {
      if (ts.isSpreadAssignment(p)) return colunasDe(p.expression, fonte);
      if (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) return [p.name.text];
      throw new Error(`coluna que o teste não sabe ler em ${fonte.fileName}: ${p.getText(fonte)}`);
    });
  if (ts.isIdentifier(no)) {
    const colunas: string[] = [];
    const visitar = (n: ts.Node) => {
      if (ts.isVariableDeclaration(n) && n.name.getText(fonte) === no.text) {
        if (n.type && ts.isTypeLiteralNode(n.type))
          colunas.push(...n.type.members.map((m) => m.name!.getText(fonte)));
        else if (n.initializer) colunas.push(...colunasDe(n.initializer, fonte));
      }
      ts.forEachChild(n, visitar);
    };
    visitar(fonte);
    if (colunas.length > 0) return colunas;
  }
  throw new Error(`gravação que o teste não sabe ler em ${fonte.fileName}: ${no.getText(fonte)}`);
}

function gravacoesEmShops(): Gravacao[] {
  return readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f))
    .flatMap((f) => {
      const texto = readFileSync(join("src", f), "utf8");
      if (!/from\(\s*["'`]shops["'`]/.test(texto)) return [];
      const fonte = ts.createSourceFile(f, texto, ts.ScriptTarget.Latest, true);
      const achadas: Gravacao[] = [];
      const visitar = (n: ts.Node) => {
        if (
          ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          ["update", "upsert"].includes(n.expression.name.text) &&
          ts.isCallExpression(n.expression.expression) &&
          ts.isPropertyAccessExpression(n.expression.expression.expression) &&
          n.expression.expression.expression.name.text === "from" &&
          /^["'`]shops["'`]/.test(n.expression.expression.arguments[0]?.getText(fonte) ?? "")
        ) {
          const cliente = n.expression.expression.expression.expression.getText(fonte);
          const servidor = ["supabaseAdmin", "admin"].includes(cliente);
          achadas.push({
            onde: f.replaceAll("\\", "/"),
            cliente,
            colunas: servidor ? [] : colunasDe(n.arguments[0]!, fonte),
          });
        }
        ts.forEachChild(n, visitar);
      };
      visitar(fonte);
      return achadas;
    });
}

describe("colunas do estabelecimento pela API", () => {
  const pelaSessao = gravacoesEmShops().filter(
    (g) => !["supabaseAdmin", "admin"].includes(g.cliente),
  );

  it("toda coluna gravada por uma tela está liberada no banco, e nenhuma sobra", () => {
    const gravadas = [...new Set(pelaSessao.flatMap((g) => g.colunas))].sort();
    expect(gravadas).toEqual(liberadasNoBanco());
  });

  it("a conexão do WhatsApp, a cobrança e as marcas da plataforma ficam fechadas", () => {
    const liberadas = liberadasNoBanco();
    for (const coluna of [
      "whatsapp_instance",
      "whatsapp_instance_name",
      "whatsapp_status",
      "active_whatsapp_provider",
      "owner_id",
      "slug",
      "plan",
      "plan_status",
      "trial_ends_at",
      "marketplace_premium",
      "claim_status",
      "rating",
    ])
      expect(liberadas).not.toContain(coluna);
  });

  it("nenhuma migração posterior devolve o UPDATE da tabela inteira", () => {
    const depois = migracoes.filter((f) => f >= "20261124003331");
    expect(depois.length).toBeGreaterThan(0);
    for (const f of depois)
      expect(readFileSync(join("supabase/migrations", f), "utf8")).not.toMatch(
        /GRANT [^;(]*\b(UPDATE|ALL)\b[^;(]* ON (TABLE )?public\.shops TO [^;]*authenticated/,
      );
  });
});
