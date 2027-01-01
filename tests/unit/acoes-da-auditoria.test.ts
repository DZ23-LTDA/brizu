import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  ACOES_DA_AUDITORIA,
  ACOES_SENSIVEIS,
  rotuloDaAcao,
} from "@/lib/plataforma/acoes-da-auditoria";

/*
 * R64 V16: o painel de segurança procurava "user.ban" e "user.impersonate", mas o que se grava é
 * "user.banned" e "user.impersonated": banir e entrar na conta de alguém nunca apareciam. Aqui os
 * nomes são tirados das gravações DE VERDADE, no código e nas migrações, e comparados com a lista.
 */
function arquivos(pasta: string, termina: RegExp): string[] {
  return readdirSync(pasta, { recursive: true, encoding: "utf8" })
    .filter((f) => termina.test(f))
    .map((f) => join(pasta, f));
}

/** o texto da chamada, do nome até o parêntese que a fecha */
function chamadas(texto: string, nome: string): string[] {
  const achadas: string[] = [];
  for (let i = texto.indexOf(`${nome}(`); i >= 0; i = texto.indexOf(`${nome}(`, i + 1)) {
    let fundo = 0;
    let j = i + nome.length;
    do {
      if (texto[j] === "(") fundo++;
      if (texto[j] === ")") fundo--;
      j++;
    } while (fundo > 0 && j < texto.length);
    achadas.push(texto.slice(i, j));
  }
  return achadas;
}

const NOME = /["']([a-z_]+(?:\.[a-z_]+)+)["']/g;
const nomes = (texto: string) => [...texto.matchAll(NOME)].map((m) => m[1]);

function gravadas(): Set<string> {
  const achadas = new Set<string>();
  for (const f of arquivos("src", /\.tsx?$/)) {
    const texto = readFileSync(f, "utf8");
    if (!/logPlatformAudit|comAuditoriaAntes/.test(texto)) continue;
    // auditar(): o atalho de platform-exclusoes.functions.ts, que recebe a ação como argumento
    for (const c of [...chamadas(texto, "logPlatformAudit"), ...chamadas(texto, "auditar")]) {
      nomes(c).forEach((n) => achadas.add(n));
    }
    // comAuditoriaAntes grava a ação antes de agir e, se ela não acontecer, "<ação>_failed"
    for (const c of chamadas(texto, "comAuditoriaAntes")) {
      nomes(c).forEach((n) => achadas.add(n).add(`${n}_failed`));
    }
  }
  for (const f of arquivos("supabase/migrations", /\.sql$/)) {
    const sql = readFileSync(f, "utf8");
    for (const [insert] of sql.matchAll(/INSERT INTO public\.platform_audit_log\b[^;]*;/g)) {
      nomes(insert).forEach((n) => achadas.add(n));
      // 'denuncia.' || _ato, com os três atos de brizu_denuncia_agir
      if (insert.includes("'denuncia.' || _ato")) {
        for (const ato of ["pedir_correcao", "encerrar_procedente", "encerrar_improcedente"]) {
          achadas.add(`denuncia.${ato}`);
        }
      }
      // 'catalogo_remocao_' || _decisao, com _decisao em ('manter', 'restaurar') na mesma função
      if (insert.includes("'catalogo_remocao_' || _decisao")) {
        achadas.add("catalogo_remocao_manter").add("catalogo_remocao_restaurar");
      }
    }
  }
  return achadas;
}

/**
 * Chamadas de comAuditoriaAntes em que a ação seguiria sem o registro: sem await nem return, com a falha tratada na
 * própria chamada, ou dentro de um try cujo catch não termina lançando.
 */
function auditoriaIgnorada(texto: string): string[] {
  const achadas: string[] = [];
  const visitar = (no: ts.Node) => {
    if (ts.isCallExpression(no) && no.expression.getText() === "comAuditoriaAntes") {
      let ignorada = !ts.isAwaitExpression(no.parent) && !ts.isReturnStatement(no.parent);
      for (let filho: ts.Node = no; filho.parent; filho = filho.parent) {
        const pai = filho.parent;
        if (!ts.isTryStatement(pai) || pai.tryBlock !== filho || !pai.catchClause) continue;
        const fim = pai.catchClause.block.statements.at(-1);
        if (!fim || !ts.isThrowStatement(fim)) ignorada = true;
      }
      if (ignorada) achadas.push(no.parent.getText().slice(0, 80));
    }
    ts.forEachChild(no, visitar);
  };
  visitar(ts.createSourceFile("a.ts", texto, ts.ScriptTarget.Latest, true));
  return achadas;
}

describe("ações da auditoria", () => {
  const reais = gravadas();

  it("a varredura acha as gravações do código e do banco", () => {
    expect(reais).toContain("shop.suspend");
    expect(reais).toContain("account_deletion.canceled");
    expect(reais).toContain("shop.create_wizard");
  });

  it("toda ação gravada está classificada (e tem nome para a tela)", () => {
    expect([...reais].filter((a) => !(a in ACOES_DA_AUDITORIA)).sort()).toEqual([]);
  });

  it("nenhum nome da lista é inventado: todos são gravados por alguém", () => {
    // a exclusão pela plataforma saiu (R64-G), mas os registros antigos continuam na tela de segurança
    const antigas = ["shop.delete", "shop.delete_failed"];
    expect(Object.keys(ACOES_DA_AUDITORIA).filter((a) => !reais.has(a))).toEqual(antigas);
    antigas.forEach((a) => expect(ACOES_SENSIVEIS).toContain(a));
  });

  it("quem audita antes espera o registro e não engole a falha dele", () => {
    const chamada = 'comAuditoriaAntes({ action: "a.b" }, () => agir())';
    for (const certo of [
      `const x = await ${chamada};`,
      `try { return await ${chamada}; } catch (e) { if (esperado(e)) return null; throw e; }`,
    ]) {
      expect(auditoriaIgnorada(certo), certo).toEqual([]);
    }
    for (const ataque of [
      `${chamada};`,
      `void ${chamada};`,
      `const x = ${chamada};`,
      `await ${chamada}.catch(() => null);`,
      `try { await ${chamada}; } catch { agir(); }`,
      `try { if (x) { await ${chamada}; } } catch (e) { if (grave(e)) throw e; }`,
    ]) {
      expect(auditoriaIgnorada(ataque), ataque).toHaveLength(1);
    }
    const codigo = arquivos("src", /\.tsx?$/)
      .map((f) => readFileSync(f, "utf8"))
      .filter((texto) => texto.includes("comAuditoriaAntes("));
    expect(codigo).not.toEqual([]);
    expect(codigo.flatMap(auditoriaIgnorada)).toEqual([]);
  });

  it("banir, entrar na conta de alguém e mexer em funções são sensíveis", () => {
    for (const a of ["user.banned", "support.session_opened", "user.role_granted", "sofia.pause"]) {
      expect(ACOES_SENSIVEIS).toContain(a);
    }
    expect(rotuloDaAcao("user.banned")).toBe("Conta bloqueada");
    expect(rotuloDaAcao("acao.antiga")).toBe("acao.antiga");
  });
});
