/**
 * Pré-checagem do DNS do e-mail (scripts/deploy/conferir-email-dns.mjs, roteiro 0.6d). O ataque é o e-mail de
 * outra pessoa com o nosso domínio no remetente: cada registro fraco ou ausente tem de bloquear. Sem rede.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dominioDoRemetente, problemasDoDns } from "../../scripts/deploy/conferir-email-dns.mjs";

const D = "brizu.example";
const bom: Record<string, string[]> = {
  [`send.${D}`]: ["v=spf1 include:amazonses.com ~all"],
  [`resend._domainkey.${D}`]: [`p=MIGfMA0GCSqGSIb3DQEBAQUAA4GN${"A".repeat(188)}`],
  [`_dmarc.${D}`]: ["v=DMARC1; p=quarantine; rua=mailto:dona@brizu.example"],
};
const conferir = (mudar: Record<string, string[]> = {}) =>
  problemasDoDns(D, async (nome) => ({ ...bom, ...mudar })[nome] ?? []);

describe("SPF, DKIM e DMARC do domínio do remetente", () => {
  it("com os três publicados, passa", async () => {
    expect(await conferir()).toEqual([]);
    expect(await conferir({ [`_dmarc.${D}`]: ["v=DMARC1;p=reject;sp=reject;pct=100"] })).toEqual(
      [],
    );
  });

  it.each([
    ["sem SPF", `send.${D}`, [], /^SPF/],
    ["dois SPF", `send.${D}`, ["v=spf1 ~all", "v=spf1 -all"], /^SPF/],
    ["SPF que aceita qualquer um", `send.${D}`, ["v=spf1 +all"], /^SPF/],
    ["SPF neutro", `send.${D}`, ["v=spf1 include:amazonses.com ?all"], /^SPF/],
    ["SPF aberto no meio", `send.${D}`, ["v=spf1 include:amazonses.com +all ~all"], /^SPF/],
    ["SPF que não autoriza ninguém", `send.${D}`, ["v=spf1 -all"], /^SPF/],
    ["SPF que autoriza outro serviço", `send.${D}`, ["v=spf1 ip4:192.0.2.1 ~all"], /^SPF/],
    ["DKIM que não é chave", `resend._domainkey.${D}`, ["v=DKIM1; p=pendente"], /^DKIM/],
    ["DMARC com p repetido", `_dmarc.${D}`, ["v=DMARC1; p=none; p=reject"], /^DMARC/],
    ["sem DKIM", `resend._domainkey.${D}`, [], /^DKIM/],
    ["DKIM revogado (p vazio)", `resend._domainkey.${D}`, ["v=DKIM1; p="], /^DKIM/],
    ["sem DMARC", `_dmarc.${D}`, [], /^DMARC/],
    ["DMARC que só observa", `_dmarc.${D}`, ["v=DMARC1; p=none"], /^DMARC/],
    ["DMARC sem política", `_dmarc.${D}`, ["v=DMARC1"], /^DMARC/],
    ["subdomínio solto", `_dmarc.${D}`, ["v=DMARC1; p=reject; sp=none"], /subdomínios/],
    ["só parte dos e-mails", `_dmarc.${D}`, ["v=DMARC1; p=reject; pct=10"], /pct/],
  ])("%s: bloqueia", async (_n, nome, textos, esperado) => {
    const problemas = await conferir({ [nome]: textos });
    expect(problemas).toHaveLength(1);
    expect(problemas[0]).toMatch(esperado);
  });

  it("falha de leitura do DNS sobe: não vira aprovação", async () => {
    await expect(
      problemasDoDns(D, async () => {
        throw new Error("SERVFAIL");
      }),
    ).rejects.toThrow("SERVFAIL");
  });

  it("acha o domínio no remetente, com e sem nome", () => {
    expect(dominioDoRemetente("Brizu <oi@Mail.Brizu.example>")).toBe("mail.brizu.example");
    expect(dominioDoRemetente("oi@brizu.example")).toBe("brizu.example");
    for (const ruim of [undefined, "", "Brizu", "oi@localhost"]) {
      expect(dominioDoRemetente(ruim)).toBeNull();
    }
  });

  it("o roteiro de deploy traz o passo e o comando", () => {
    const roteiro = readFileSync(
      join(__dirname, "..", "..", "docs", "deploy", "roteiro-de-deploy.md"),
      "utf8",
    );
    expect(roteiro).toMatch(/### 0\.6d /);
    expect(roteiro).toContain("node scripts/deploy/conferir-email-dns.mjs");
  });
});
