/**
 * Pré-checagem do deploy da confirmação automática do Supabase Auth
 * (scripts/deploy/conferir-auth.mjs, migração 20261124002130): só passa com
 * mailer_autoconfirm e phone_autoconfirm iguais a false e com o SSO SAML
 * desligado (saml_enabled igual a false, R20). Garante também que o
 * roteiro de deploy cita o passo (etapa 0.6) e o resumo dos bloqueadores, e que
 * as variáveis documentam o JWT de 600 s.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SENHA_NOVA_MINIMA } from "../../src/lib/conta/senha-nova";
import { problemaDoCaptcha, problemasDoAuth } from "../../scripts/deploy/conferir-auth.mjs";

const raiz = join(__dirname, "..", "..");
const roteiro = readFileSync(join(raiz, "docs", "deploy", "roteiro-de-deploy.md"), "utf8");
const script = readFileSync(join(raiz, "scripts", "deploy", "conferir-auth.mjs"), "utf8");
const variaveis = readFileSync(join(raiz, "docs", "deploy", "coolify-variaveis.md"), "utf8");

const ok = {
  mailer_autoconfirm: false,
  phone_autoconfirm: false,
  saml_enabled: false,
  passkeys_enabled: false,
};

describe("pré-checagem da confirmação automática do Auth", () => {
  it("passa só com as duas confirmações automáticas e o SAML desligados", () => {
    expect(problemasDoAuth(ok)).toEqual([]);
  });

  it("bloqueia com qualquer uma ligada", () => {
    expect(problemasDoAuth({ ...ok, mailer_autoconfirm: true })).toHaveLength(1);
    expect(problemasDoAuth({ ...ok, phone_autoconfirm: true })).toHaveLength(1);
    expect(
      problemasDoAuth({ ...ok, mailer_autoconfirm: true, phone_autoconfirm: true }),
    ).toHaveLength(2);
  });

  it("bloqueia quando o campo falta ou não é booleano (não prova nada)", () => {
    expect(problemasDoAuth({ ...ok, mailer_autoconfirm: undefined })).toHaveLength(1);
    expect(problemasDoAuth({ ...ok, mailer_autoconfirm: "false" })).toHaveLength(1);
    expect(problemasDoAuth({ ...ok, phone_autoconfirm: undefined })).toHaveLength(1);
    for (const valor of [true, undefined, "false"]) {
      expect(problemasDoAuth({ ...ok, passkeys_enabled: valor })).toEqual([
        expect.stringContaining("passkeys_enabled"),
      ]);
    }
    expect(problemasDoAuth({ ...ok, phone_autoconfirm: "false" })).toHaveLength(1);
    expect(problemasDoAuth(null)).toHaveLength(1);
  });

  it("SAML (R20): só passa com saml_enabled igual a false", () => {
    const saml = (c: object) =>
      problemasDoAuth(c).filter((p: string) => p.includes("saml_enabled"));
    expect(saml(ok)).toEqual([]);
    expect(saml({ ...ok, saml_enabled: true })).toEqual([
      expect.stringContaining("SSO SAML ligado"),
    ]);
    // ausente ou não booleano: bloqueia, com a mensagem de que não há prova
    const { saml_enabled: _fora, ...semCampo } = ok;
    expect(saml(semCampo)).toEqual([expect.stringContaining("não dá para provar")]);
    for (const valor of ["false", null, 0, undefined]) {
      expect(saml({ ...ok, saml_enabled: valor })).toEqual([
        expect.stringContaining("não dá para provar"),
      ]);
    }
  });

  it("captcha (R64-A): só a recusa por captcha prova que está ligado", () => {
    expect(problemaDoCaptcha({ code: 400, error_code: "captcha_failed" })).toBeNull();
    expect(problemaDoCaptcha({ code: 400, error_code: "invalid_credentials" })).toMatch(
      /sem captcha/,
    );
    for (const resposta of [{ error_code: "over_request_rate_limit" }, {}, null]) {
      expect(() => problemaDoCaptcha(resposta)).toThrow(/não prova nada/);
    }
    expect(roteiro).toMatch(/### 0\.6c /);
    expect(roteiro).toContain("conferir-auth.mjs --captcha");
  });

  it("o roteiro de deploy tem o passo e o bloqueador", () => {
    expect(roteiro).toMatch(/### 0\.6 /);
    expect(roteiro).toContain("node scripts/deploy/conferir-auth.mjs");
    expect(roteiro).toMatch(/\| 0\.6 +\| confirmação automática/);
    expect(roteiro).toContain('"saml_enabled":false');
    // a linha de ok que o roteiro manda esperar é a que o script imprime
    const linhaOk = /console\.log\("(ok: [^"]+)"\)/.exec(script)?.[1];
    expect(linhaOk).toBeTruthy();
    expect(roteiro).toContain(linhaOk);
    // as duas mensagens do SAML que o roteiro ensina a ler existem no script
    for (const trecho of ["SSO SAML ligado", "não dá para provar que o SSO SAML está desligado"]) {
      expect(script).toContain(trecho);
      // o roteiro quebra linhas: compara com os espaços normalizados
      expect(roteiro.replace(/\s+/g, " ")).toContain(trecho);
    }
  });

  it("o vínculo manual de identidades é conferido no painel: o settings não o mostra", () => {
    expect(roteiro).toMatch(/Allow manual linking[^\n]*DESLIGADO/);
    expect(script).toContain("Allow manual linking");
  });

  it("validade do SMS e limites do projeto são conferidos no painel: o settings não os mostra", () => {
    expect(roteiro).toMatch(/"SMS OTP Expiry" = 600/);
    expect(script).toContain("validade do código por SMS de 600 s");
    expect(roteiro).toContain("rate_limit_sms_sent");
    expect(roteiro).toContain("rate_limit_email_sent");
    expect(script).toContain("limites por hora de SMS e de e-mails do projeto");
  });

  it("o mínimo da senha do Auth é o do app, no local e no roteiro", () => {
    const config = readFileSync(join(raiz, "supabase", "config.toml"), "utf8");
    expect(config).toMatch(new RegExp(`^minimum_password_length = ${SENHA_NOVA_MINIMA}\r?$`, "m"));
    expect(roteiro).toContain(`"Minimum password length" = ${SENHA_NOVA_MINIMA}`);
    expect(script).toContain(`tamanho mínimo da senha ${SENHA_NOVA_MINIMA}`);
  });

  it("as variáveis documentam o JWT de 600 s e o autoconfirm desligado", () => {
    expect(variaveis).toMatch(/GOTRUE_JWT_EXP[^\n]*600/);
    expect(variaveis).toMatch(/autoconfirm/i);
  });
});
