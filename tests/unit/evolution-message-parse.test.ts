import { describe, it, expect } from "vitest";
import {
  countWebhookMessages,
  extractBody,
  VISUALIZACAO_UNICA,
  extractPhone,
  extractPhoneFromJid,
  telefoneDoContato,
  normalizeTextForIntent,
} from "@/lib/atendimento/evolution-message-parse";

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
  it("retorna null para @lid (identificador anônimo, não é telefone)", () => {
    expect(extractPhoneFromJid("123456789012345@lid")).toBeNull();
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
  it("grupo e broadcast não viram conversa individual, mesmo com alternativo", () => {
    expect(
      extractPhone({ remoteJid: "group@g.us", remoteJidAlt: "5511@s.whatsapp.net" }),
    ).toBeNull();
    expect(
      extractPhone({ remoteJid: "status@broadcast", remoteJidAlt: "5511@s.whatsapp.net" }),
    ).toBeNull();
  });
  it("o alternativo vale para @lid ou remoteJid ausente, nunca contra um remoteJid presente", () => {
    // sem remoteJid: o alternativo é a única identidade
    expect(extractPhone({ remoteJidAlt: "5511@s.whatsapp.net" })).toBe("5511");
    expect(extractPhone({ remoteJid: "invalido", remoteJidAlt: "5511@s.whatsapp.net" })).toBe(null);
  });
  it("@lid sem remoteJidAlt não vira telefone", () => {
    expect(extractPhone({ remoteJid: "123456789012345@lid" })).toBeNull();
  });
  it("retorna null quando key indefinida", () => {
    expect(extractPhone(undefined)).toBeNull();
  });
});

describe("telefoneDoContato", () => {
  it("contato comum: telefone do remoteJid", () => {
    expect(telefoneDoContato({ remoteJid: "5511987654321@s.whatsapp.net" })).toBe("5511987654321");
  });
  it("contato @lid com telefone em remoteJidAlt", () => {
    expect(
      telefoneDoContato({ remoteJid: "123@lid", remoteJidAlt: "5511999998888@s.whatsapp.net" }),
    ).toBe("5511999998888");
  });
  it("contato @lid com telefone em id", () => {
    expect(telefoneDoContato({ remoteJid: "123@lid", id: "5511977776666@s.whatsapp.net" })).toBe(
      "5511977776666",
    );
  });
  it("contato @lid sem telefone em lugar nenhum: null", () => {
    expect(telefoneDoContato({ remoteJid: "123@lid", id: "123@lid" })).toBeNull();
  });
  it("id só com dígitos (o próprio LID) não vira telefone", () => {
    expect(
      telefoneDoContato({ remoteJid: "123456789012345@lid", id: "123456789012345" }),
    ).toBeNull();
  });
  it("remoteJid presente e não resolvido: null, mesmo com alternativo", () => {
    expect(
      telefoneDoContato({ remoteJid: "invalido", remoteJidAlt: "5511@s.whatsapp.net" }),
    ).toBeNull();
  });
  it("sem remoteJid: id só com dígitos (formato antigo) vale como telefone", () => {
    expect(telefoneDoContato({ id: "5511987654321" })).toBe("5511987654321");
  });
  it("sem remoteJid: alternativo antes do id", () => {
    expect(
      telefoneDoContato({ id: "5511000000000", remoteJidAlt: "5511999998888@s.whatsapp.net" }),
    ).toBe("5511999998888");
  });
  it("grupo e broadcast: null", () => {
    expect(telefoneDoContato({ id: "123-456@g.us" })).toBeNull();
    expect(
      telefoneDoContato({ remoteJid: "status@broadcast", remoteJidAlt: "5511@s.whatsapp.net" }),
    ).toBeNull();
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
  it("documento com legenda, solto ou embrulhado, e mensagem temporária", () => {
    const documentMessage = { fileName: "a.pdf", caption: "segue", url: "u" };
    const r = { body: "a.pdf\nsegue", media_type: "document", media_url: "u" };
    expect(extractBody({ documentMessage })).toEqual(r);
    expect(extractBody({ documentWithCaptionMessage: { message: { documentMessage } } })).toEqual(
      r,
    );
    // o WhatsApp repete o nome na legenda quando não há uma
    expect(extractBody({ documentMessage: { fileName: "a.pdf", caption: "a.pdf" } }).body).toBe(
      "a.pdf",
    );
    expect(extractBody({ ephemeralMessage: { message: { conversation: "oi" } } }).body).toBe("oi");
    expect(extractBody({ ptvMessage: { url: "u" } }).media_type).toBe("video");
  });
  it.each(["viewOnceMessage", "viewOnceMessageV2", "viewOnceMessageV2Extension"])(
    "%s: diz que chegou, sem legenda nem endereço",
    (tipo) => {
      const message = { imageMessage: { caption: "só você", url: "u" } };
      expect(extractBody({ [tipo]: { message } })).toEqual({
        body: VISUALIZACAO_UNICA,
        media_type: "image",
        media_url: null,
      });
    },
  );
  it("áudio de visualização única não chega como áudio, que seria transcrito", () => {
    expect(
      extractBody({ viewOnceMessageV2: { message: { audioMessage: { url: "u" } } } }).media_type,
    ).toBe("document");
    // sem arquivo conhecido dentro, vale o aviso geral
    expect(extractBody({ viewOnceMessage: { message: {} } }).body).toBeNull();
  });
  it("embrulho sem fim não derruba o webhook", () => {
    let m: Parameters<typeof extractBody>[0] = { conversation: "oi" };
    for (let i = 0; i < 50_000; i++) m = { ephemeralMessage: { message: m } };
    expect(extractBody(m).body).toBeNull();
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
