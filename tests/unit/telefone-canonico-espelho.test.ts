// Espelho da forma canônica do telefone (F23, migração 20261124002390): a regra
// do servidor (telefoneNacional) e a do banco (tests/sql/telefone-canonico.sql)
// usam a MESMA lista de casos, e este teste garante que as duas listas não se
// separam.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractPhoneFromJid } from "@/lib/atendimento/evolution-message-parse";
import { MENSAGEM_TELEFONE_INVALIDO, paraEnvioWhatsApp, telefoneNacional } from "@/lib/comum/phone";
import { bookingClientSchema } from "@/lib/comum/validation";

type Caso = { entrada: string; nacional: string | null; valido: boolean };

const casos = JSON.parse(readFileSync("tests/fixtures/telefones-canonicos.json", "utf8")) as Caso[];

function casosDoTesteSql(): Caso[] {
  const sql = readFileSync("tests/sql/telefone-canonico.sql", "utf8");
  const trecho = sql.split("-- casos:inicio")[1]?.split("-- casos:fim")[0] ?? "";
  const linha = /\('((?:[^']|'')*)',\s*(NULL|'((?:[^']|'')*)'),\s*(true|false)\)/g;
  return [...trecho.matchAll(linha)].map((m) => ({
    entrada: m[1].replaceAll("''", "'"),
    nacional: m[2] === "NULL" ? null : m[3].replaceAll("''", "'"),
    valido: m[4] === "true",
  }));
}

describe("telefoneNacional (espelho do banco)", () => {
  it("o teste SQL usa exatamente a lista da fixture", () => {
    expect(casosDoTesteSql()).toEqual(casos);
    expect(casos.length).toBeGreaterThan(10);
  });

  it.each(casos)("$entrada", ({ entrada, nacional, valido }) => {
    expect(telefoneNacional(entrada)).toBe(valido ? nacional : null);
  });

  it("número antigo sem o 9 envia com o 9; dois números diferentes não viram um", () => {
    expect(paraEnvioWhatsApp("6181234567")).toBe("5561981234567");
    expect(telefoneNacional("6181234567")).not.toBe(telefoneNacional("6131234567"));
    expect(telefoneNacional("61981234567")).not.toBe(telefoneNacional("61971234567"));
    // o rádio (prefixo 7) também ganhou o 9: 7xxxxxxx vira 97xxxxxxx
    expect(telefoneNacional("6171234567")).toBe("61971234567");
    expect(paraEnvioWhatsApp("6171234567")).toBe("5561971234567");
    expect(telefoneNacional("6171234567")).not.toBe(telefoneNacional("6131234567"));
  });

  it("o JID antigo (sem o 9) chega ao banco como está e a forma canônica traz o 9", () => {
    // a mensagem que entra: o servidor só tira o que não é dígito; quem casa com a
    // ficha é o banco (supabase/verificacoes/nono-digito.sql), pela mesma regra
    const recebido = extractPhoneFromJid("556181234567@s.whatsapp.net");
    expect(recebido).toBe("556181234567");
    expect(telefoneNacional(recebido)).toBe("61981234567");
    // com o 9 (número novo) a forma canônica é a mesma: uma só ficha
    expect(telefoneNacional(extractPhoneFromJid("5561981234567@s.whatsapp.net"))).toBe(
      "61981234567",
    );
  });

  it("nulo e indefinido são inválidos", () => {
    expect(telefoneNacional(null)).toBeNull();
    expect(telefoneNacional(undefined)).toBeNull();
  });
});

describe("formulário público de agendamento (a mesma regra)", () => {
  const base = { name: "Fulana", paymentMethod: "LOCAL" as const };

  it("aceita telefone do Brasil em qualquer formato", () => {
    expect(bookingClientSchema.safeParse({ ...base, phone: "(61) 98888-7777" }).success).toBe(true);
    expect(bookingClientSchema.safeParse({ ...base, phone: "+55 61 3333-4444" }).success).toBe(
      true,
    );
  });

  it("recusa fora do padrão com a mensagem para quem digita", () => {
    const r = bookingClientSchema.safeParse({ ...base, phone: "+1 415 555 2671" });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toContain(MENSAGEM_TELEFONE_INVALIDO);
  });
});

describe("paraEnvioWhatsApp (o 55 é posto no envio)", () => {
  it("põe o 55 no número nacional e aceita a ficha antiga com 55 ou +55", () => {
    expect(paraEnvioWhatsApp("11987654321")).toBe("5511987654321");
    expect(paraEnvioWhatsApp("5511987654321")).toBe("5511987654321");
    expect(paraEnvioWhatsApp("+55 (11) 98765-4321")).toBe("5511987654321");
    expect(paraEnvioWhatsApp("1133334444")).toBe("551133334444");
  });

  it("ficha fora do padrão não recebe: estrangeira, curta ou vazia", () => {
    expect(paraEnvioWhatsApp("+1 415 555 2671")).toBeNull();
    // "+" de outro país com 11 dígitos nunca vira DDD brasileiro
    expect(paraEnvioWhatsApp("+7 999 123 4567")).toBeNull();
    expect(paraEnvioWhatsApp("5511")).toBeNull();
    expect(paraEnvioWhatsApp(null)).toBeNull();
  });
});
