/**
 * Pré-checagem do deploy da confirmação automática do Supabase Auth
 * (scripts/deploy/conferir-auth.mjs, migração 20261124002130): só passa com
 * mailer_autoconfirm e phone_autoconfirm iguais a false. Garante também que o
 * roteiro de deploy cita o passo (etapa 0.6) e o resumo dos bloqueadores, e que
 * as variáveis documentam o JWT de 600 s.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { problemasDoAuth } from "../../scripts/deploy/conferir-auth.mjs";

const raiz = join(__dirname, "..", "..");
const roteiro = readFileSync(join(raiz, "docs", "deploy", "roteiro-de-deploy.md"), "utf8");
const variaveis = readFileSync(join(raiz, "docs", "deploy", "coolify-variaveis.md"), "utf8");

describe("pré-checagem da confirmação automática do Auth", () => {
  it("passa só com as duas confirmações automáticas desligadas", () => {
    expect(problemasDoAuth({ mailer_autoconfirm: false, phone_autoconfirm: false })).toEqual([]);
  });

  it("bloqueia com qualquer uma ligada", () => {
    expect(problemasDoAuth({ mailer_autoconfirm: true, phone_autoconfirm: false })).toHaveLength(1);
    expect(problemasDoAuth({ mailer_autoconfirm: false, phone_autoconfirm: true })).toHaveLength(1);
    expect(problemasDoAuth({ mailer_autoconfirm: true, phone_autoconfirm: true })).toHaveLength(2);
  });

  it("bloqueia quando o campo falta ou não é booleano (não prova nada)", () => {
    expect(problemasDoAuth({ phone_autoconfirm: false })).toHaveLength(1);
    expect(problemasDoAuth({ mailer_autoconfirm: "false", phone_autoconfirm: false })).toHaveLength(
      1,
    );
    expect(problemasDoAuth(null)).toHaveLength(1);
  });

  it("o roteiro de deploy tem o passo e o bloqueador", () => {
    expect(roteiro).toMatch(/### 0\.6 /);
    expect(roteiro).toContain("node scripts/deploy/conferir-auth.mjs");
    expect(roteiro).toMatch(/\| 0\.6 +\| confirmação automática/);
  });

  it("as variáveis documentam o JWT de 600 s e o autoconfirm desligado", () => {
    expect(variaveis).toMatch(/GOTRUE_JWT_EXP[^\n]*600/);
    expect(variaveis).toMatch(/autoconfirm/i);
  });
});
