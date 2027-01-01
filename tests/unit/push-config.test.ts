import { createECDH } from "node:crypto";
import { describe, expect, it } from "vitest";
import { configDoPush } from "@/lib/infra/push.server";

/*
 * PWA: o botão de notificações só é funcional com um PAR VAPID válido e
 * coerente (o mesmo que o envio usa). A pública vai ao navegador; a privada
 * nunca. Par sintético gerado aqui mesmo.
 */
function par() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    publica: ecdh.getPublicKey().toString("base64url"),
    privada: ecdh.getPrivateKey().toString("base64url"),
  };
}

describe("configDoPush", () => {
  it("par válido: ativo e devolve só a pública", () => {
    const { publica, privada } = par();
    const r = configDoPush({ VAPID_PUBLIC_KEY: publica, VAPID_PRIVATE_KEY: privada });
    expect(r).toEqual({ ativo: true, chavePublica: publica });
    expect(JSON.stringify(r)).not.toContain(privada);
  });

  it("privada sem os zeros à esquerda (31 bytes, como o ECDH do Node gera às vezes): aceita e completa", () => {
    // procura um par cuja privada comece com byte zero (1 em 256)
    let ecdh = createECDH("prime256v1");
    do {
      ecdh = createECDH("prime256v1");
      ecdh.generateKeys();
    } while (ecdh.getPrivateKey().length === 32);
    const publica = ecdh.getPublicKey().toString("base64url");
    const curta = ecdh.getPrivateKey();
    expect(curta.length).toBeLessThan(32);
    const r = configDoPush({
      VAPID_PUBLIC_KEY: publica,
      VAPID_PRIVATE_KEY: curta.toString("base64url"),
    });
    expect(r).toEqual({ ativo: true, chavePublica: publica });
  });

  it("aceita a pública com padding '='", () => {
    const { publica, privada } = par();
    const r = configDoPush({ VAPID_PUBLIC_KEY: `${publica}=`, VAPID_PRIVATE_KEY: privada });
    expect(r.ativo).toBe(true);
  });

  it("aceita as chaves em base64 padrão (+ e /), como vêm de alguns painéis", () => {
    const { publica, privada } = par();
    const padrao = (b64url: string) => Buffer.from(b64url, "base64url").toString("base64");
    const r = configDoPush({
      VAPID_PUBLIC_KEY: padrao(publica),
      VAPID_PRIVATE_KEY: padrao(privada),
    });
    expect(r).toEqual({ ativo: true, chavePublica: publica });
  });

  it("par incoerente (pública de outro par): inativo", () => {
    const a = par();
    const b = par();
    expect(configDoPush({ VAPID_PUBLIC_KEY: a.publica, VAPID_PRIVATE_KEY: b.privada }).ativo).toBe(
      false,
    );
  });

  it("chave ausente, curta, fora do formato ou com tamanho errado: inativo", () => {
    const { publica, privada } = par();
    expect(configDoPush({ VAPID_PUBLIC_KEY: publica }).ativo).toBe(false);
    expect(configDoPush({ VAPID_PRIVATE_KEY: privada }).ativo).toBe(false);
    expect(configDoPush({ VAPID_PUBLIC_KEY: "curta", VAPID_PRIVATE_KEY: privada }).ativo).toBe(
      false,
    );
    expect(
      configDoPush({ VAPID_PUBLIC_KEY: `A${"a".repeat(86)}`, VAPID_PRIVATE_KEY: privada }).ativo,
    ).toBe(false);
    expect(configDoPush({ VAPID_PUBLIC_KEY: publica, VAPID_PRIVATE_KEY: "x$y" }).ativo).toBe(false);
    expect(configDoPush({}).ativo).toBe(false);
  });

  it("contato VAPID fora de mailto:/https: deixa o push inativo (o envio falharia)", () => {
    const { publica, privada } = par();
    const base = { VAPID_PUBLIC_KEY: publica, VAPID_PRIVATE_KEY: privada };
    expect(configDoPush({ ...base, VAPID_SUBJECT: "http://brizu.invalid" }).ativo).toBe(false);
    expect(configDoPush({ ...base, VAPID_SUBJECT: "contato@brizu" }).ativo).toBe(false);
    expect(configDoPush({ ...base, VAPID_SUBJECT: "mailto:contato@brizu.invalid" }).ativo).toBe(
      true,
    );
    expect(configDoPush({ ...base, VAPID_SUBJECT: "https://brizu.invalid" }).ativo).toBe(true);
    // espaço sobrando do painel não desliga o push
    expect(configDoPush({ ...base, VAPID_SUBJECT: "  mailto:contato@brizu.invalid  " }).ativo).toBe(
      true,
    );
  });

  it("o cliente não tem mais chave VAPID fixa no código", async () => {
    const { readFileSync } = await import("node:fs");
    const cliente = readFileSync("src/lib/infra/push-client.ts", "utf8");
    expect(cliente).not.toMatch(/export const VAPID_PUBLIC_KEY/);
    expect(cliente).toMatch(/config\.chavePublica/);
  });
});
