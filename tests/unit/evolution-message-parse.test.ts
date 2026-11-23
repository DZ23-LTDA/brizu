import { describe, it, expect } from "vitest";
import {
  countWebhookMessages,
  extractBody,
  extractPhone,
  extractPhoneFromJid,
  normalizeTextForIntent,
  sanitizeWebhookPayload,
} from "@/lib/evolution-message-parse";

describe("extractPhoneFromJid", () => {
  it("extrai número de JID padrão", () => {
    expect(extractPhoneFromJid("5511987654321@s.whatsapp.net")).toBe("5511987654321");
  });
  it("retorna null para grupo (@g.us)", () => {
    expect(extractPhoneFromJid("123-456@g.us")).toBeNull();
  });
  it("retorna null para broadcast", () => {
    expect(extractPhoneFromJid("status@broadcast")).toBeNull();
  });
  it("retorna null para undefined", () => {
    expect(extractPhoneFromJid(undefined)).toBeNull();
  });
  it("remove caracteres não numéricos", () => {
    expect(extractPhoneFromJid("+55 (11) 98765-4321@s.whatsapp.net")).toBe("5511987654321");
  });
});

describe("extractPhone", () => {
  it("usa remoteJidAlt quando remoteJid é @lid", () => {
    expect(
      extractPhone({ remoteJid: "abc@lid", remoteJidAlt: "5511999998888@s.whatsapp.net" }),
    ).toBe("5511999998888");
  });
  it("cai no remoteJidAlt se remoteJid não resolver", () => {
    expect(extractPhone({ remoteJid: "group@g.us", remoteJidAlt: "5511@s.whatsapp.net" })).toBe(
      "5511",
    );
  });
  it("retorna null quando key indefinida", () => {
    expect(extractPhone(undefined)).toBeNull();
  });
});

describe("extractBody", () => {
  it("texto simples (conversation)", () => {
    expect(extractBody({ conversation: "oi" })).toEqual({
      body: "oi",
      media_type: null,
      media_url: null,
    });
  });
  it("texto estendido", () => {
    expect(extractBody({ extendedTextMessage: { text: "olá" } }).body).toBe("olá");
  });
  it("imagem com caption", () => {
    const r = extractBody({ imageMessage: { caption: "foto", url: "u" } });
    expect(r).toEqual({ body: "foto", media_type: "image", media_url: "u" });
  });
  it("imagem sem caption usa placeholder", () => {
    expect(extractBody({ imageMessage: { url: "u" } }).body).toBe("[imagem]");
  });
  it("áudio retorna placeholder", () => {
    expect(extractBody({ audioMessage: { url: "u" } })).toEqual({
      body: "[áudio]",
      media_type: "audio",
      media_url: "u",
    });
  });
  it("documento usa fileName", () => {
    expect(extractBody({ documentMessage: { fileName: "a.pdf", url: "u" } }).body).toBe("a.pdf");
  });
  it("mensagem vazia", () => {
    expect(extractBody(undefined)).toEqual({ body: null, media_type: null, media_url: null });
  });
});

describe("normalizeTextForIntent", () => {
  it("remove acentos e baixa caixa", () => {
    expect(normalizeTextForIntent("Olá, TUDO bem?")).toBe("ola, tudo bem?");
  });
  it("trata null/undefined como vazio", () => {
    expect(normalizeTextForIntent(null)).toBe("");
    expect(normalizeTextForIntent(undefined)).toBe("");
  });
});

describe("countWebhookMessages", () => {
  it("array → length", () => {
    expect(countWebhookMessages([1, 2, 3])).toBe(3);
  });
  it("objeto com array messages", () => {
    expect(countWebhookMessages({ messages: [{}, {}] })).toBe(2);
  });
  it("objeto único com key → 1", () => {
    expect(countWebhookMessages({ key: { id: "x" } })).toBe(1);
  });
  it("payload vazio → 0", () => {
    expect(countWebhookMessages({})).toBe(0);
    expect(countWebhookMessages(null)).toBe(0);
  });
});

describe("sanitizeWebhookPayload", () => {
  it("redige apikey", () => {
    const safe = sanitizeWebhookPayload({ event: "x", apikey: "SECRET_123", data: { ok: 1 } });
    expect(safe.apikey).toBe("[redacted]");
    expect(safe.event).toBe("x");
  });
  it("não muta o original", () => {
    const src = { apikey: "K" };
    sanitizeWebhookPayload(src);
    expect(src.apikey).toBe("K");
  });
});
