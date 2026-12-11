import { describe, expect, it } from "vitest";
import {
  comDdi55PeloTamanho,
  paraContatoGoogle,
  telefoneEnvioBR,
  telefoneLoginBR,
} from "@/lib/phone";
import { linkWhatsApp, normalizePhone } from "@/lib/format";
import { mesclarContato, montarContato } from "@/lib/google-contatos.server";

/*
 * Correção 6 (telefone num lugar só): cada regra nova tem de dar EXATAMENTE o
 * que dava o código antigo no ponto em que foi trocada. As versões antigas
 * estão copiadas aqui, literalmente, de antes da troca. O login por WhatsApp e
 * o gancho de avaliações mudaram DE PROPÓSITO depois (decisão do orquestrador,
 * 2026-12-02): o novo comportamento deles está no fim do arquivo.
 */

// src/lib/auth-otp.functions.ts (normalizePhone)
function antigoOtp(input: string): string {
  const digits = (input || "").replace(/\D/g, "");
  if (!digits) return "";
  return digits.startsWith("55") ? digits : `55${digits}`;
}

// src/lib/lista-espera.server.ts (telefoneComDdi) e
// src/lib/review-notifications.functions.ts (normalizePhone): idênticas
function antigoPorTamanho(raw: string): string | null {
  const digitos = raw.replace(/\D/g, "");
  if (digitos.length < 10) return null;
  return digitos.length <= 11 ? `55${digitos}` : digitos;
}

// src/lib/google-contatos.server.ts (montarContato, só o telefone)
function antigoGoogle(phone: string | null): string | null {
  const bruto = (phone ?? "").trim();
  const digitos = bruto.replace(/\D/g, "");
  const dddBrasileiro = /^[1-9][1-9]/.test(digitos);
  return !digitos
    ? null
    : bruto.startsWith("+")
      ? `+${digitos}`
      : digitos.length >= 12 && digitos.startsWith("55")
        ? `+${digitos}`
        : (digitos.length === 10 || digitos.length === 11) && dddBrasileiro
          ? `+55${digitos}`
          : bruto;
}

// src/lib/format.ts (linkWhatsApp, só a parte do número)
function antigoLink(telefone: string | null | undefined, texto?: string): string {
  const digitos = (telefone ?? "").replace(/\D/g, "");
  const q = texto ? `?text=${encodeURIComponent(texto)}` : "";
  return `https://wa.me/${digitos}${q}`;
}

const ENTRADAS = [
  "",
  " ",
  "abc",
  "123",
  "9876-5432",
  "98765-4321",
  "1134567890",
  "11987654321",
  "(11) 98765-4321",
  "  21 3333-4444  ",
  "+55 11 98765-4321",
  "+55 (21) 3333-4444",
  "5511987654321",
  "551134567890",
  "55991234567", // DDD 55 (RS), 11 dígitos
  "5532345678", // DDD 55, fixo de 10 dígitos
  "55 (55) 99123-4567",
  "011987654321",
  "0800 123 4567",
  "00 55 11 98765 4321",
  "+1 415 555 2671",
  "+351 912 345 678",
  "11 98765-4321 ramal 22",
  "12345678901234",
  "+",
  "+ 11 98765-4321",
];

describe("telefone num lugar só: mesma saída que o código antigo", () => {
  it.each(ENTRADAS)("lista de espera e avaliação (DDI pelo tamanho): %j", (e) => {
    expect(comDdi55PeloTamanho(e)).toBe(antigoPorTamanho(e));
  });

  it.each([...ENTRADAS, null])("contato do Google: %j", (e) => {
    expect(paraContatoGoogle(e)).toBe(antigoGoogle(e));
    const contato = montarContato({ name: "Ana", phone: e, email: null });
    const esperado = antigoGoogle(e);
    expect(contato.phoneNumbers).toEqual(esperado ? [{ value: esperado, type: "mobile" }] : []);
  });

  it.each([...ENTRADAS, null, undefined])("link do WhatsApp e normalizePhone: %j", (e) => {
    expect(linkWhatsApp(e, "Olá, tudo bem?")).toBe(antigoLink(e, "Olá, tudo bem?"));
    expect(linkWhatsApp(e)).toBe(antigoLink(e));
    if (typeof e === "string") expect(normalizePhone(e)).toBe(e.replace(/\D/g, ""));
  });

  it("nulo e indefinido: DDI pelo tamanho lança, como antes", () => {
    for (const e of [null, undefined] as unknown as string[]) {
      expect(() => antigoPorTamanho(e)).toThrow(TypeError);
      expect(() => comDdi55PeloTamanho(e)).toThrow(TypeError);
    }
  });

  it("normalizePhone com valor que não é string lança, como antes", () => {
    const antigo = (raw: string) => raw.replace(/\D/g, "");
    for (const e of [null, undefined, 123, true, {}, [1, 2]] as unknown as string[]) {
      expect(() => antigo(e)).toThrow(TypeError);
      expect(() => normalizePhone(e)).toThrow(TypeError);
    }
  });
});

/*
 * Nos pontos trocados, as regras novas só recebem string: o login valida com
 * zod (phone: z.string()), a lista de espera passa `phone ?? ""`, a avaliação
 * só chama com `profile.phone` verdadeiro e o gancho e o Google já tratavam
 * nulo (cobertos acima). A tolerância a nulo de `soDigitos` não muda nenhum
 * desses pontos.
 */
describe("os pontos trocados só passam string às regras novas", () => {
  it("lista de espera e avaliação: entrada sempre string", async () => {
    const { readFileSync } = await import("node:fs");
    const lista = readFileSync("src/lib/lista-espera.server.ts", "utf8");
    const aval = readFileSync("src/lib/review-notifications.functions.ts", "utf8");
    expect(lista).toContain('comDdi55PeloTamanho(linha.clients?.phone ?? "")');
    expect(aval).toContain("profile?.phone ? telefoneEnvioBR(profile.phone) : null");
  });
});

// src/lib/google-contatos.server.ts (mesclarContato): só a parte dos
// telefones mudou (o "digitos" local); copiada literalmente
type Tel = { value?: string; type?: string };
function antigoMesclarTelefones(
  atuais: Tel[] | undefined,
  doBrizu: { value: string; type: string }[],
) {
  const digitos = (v?: string) => (v ?? "").replace(/\D/g, "");
  const limpar = (x: Tel) =>
    x.type ? { value: x.value ?? "", type: x.type } : { value: x.value ?? "" };
  const telefones = (atuais ?? []).filter((t) => t.value).map(limpar);
  for (const novo of doBrizu) {
    if (!telefones.some((t) => digitos(t.value) === digitos(novo.value))) telefones.unshift(novo);
  }
  return telefones;
}

describe("mesclarContato: telefones do Google x do Brizu como antes", () => {
  const ATUAIS: (Tel[] | undefined)[] = [
    undefined,
    [],
    [{ value: "+55 11 98765-4321", type: "mobile" }],
    [{ value: "(11) 98765-4321" }],
    [{ value: "" }, { value: undefined, type: "work" }],
    [{ value: "+5511987654321" }, { value: "21 3333-4444", type: "home" }],
    [{ value: "abc" }],
  ];
  const TELEFONES_BRIZU: (string | null | undefined)[] = [
    null,
    undefined,
    "",
    "11987654321",
    "(21) 3333-4444",
    "+351 912 345 678",
    "abc",
  ];
  for (const atuais of ATUAIS) {
    for (const fone of TELEFONES_BRIZU) {
      it(`${JSON.stringify(atuais)} + ${JSON.stringify(fone)}`, () => {
        const brizu = montarContato({ name: "Ana", phone: fone ?? null, email: null });
        const { corpo } = mesclarContato({ phoneNumbers: atuais }, brizu);
        const esperado = antigoMesclarTelefones(atuais, brizu.phoneNumbers);
        expect(corpo.phoneNumbers ?? []).toEqual(esperado);
      });
    }
  }
  it("undefined no Google e no Brizu, como null", () => {
    expect(paraContatoGoogle(undefined)).toBe(antigoGoogle(null));
  });
});

/*
 * Decisões do orquestrador (2026-12-02), com mudança de comportamento
 * intencional no login por WhatsApp:
 * 1) o 55 vem pelo TAMANHO, como na lista de espera e na avaliação;
 * 2) menos de 10 dígitos é recusado;
 * 5) tela e servidor usam a mesma regra (telefoneLoginBR).
 */
describe("login por WhatsApp: telefoneLoginBR", () => {
  it.each([
    ["55991234567", "5555991234567"], // DDD 55 (RS) sem DDI: era recusado
    ["(55) 99123-4567", "5555991234567"],
    ["5532345678", "555532345678"], // fixo do DDD 55
    ["11987654321", "5511987654321"],
    ["(11) 98765-4321", "5511987654321"],
    ["1134567890", "551134567890"],
    ["5511987654321", "5511987654321"], // já com DDI
    ["+55 (21) 3333-4444", "552133334444"],
    ["551134567890", "551134567890"],
  ])("%j vira %j", (entrada, saida) => {
    expect(telefoneLoginBR(entrada)).toBe(saida);
  });

  it.each([
    "",
    "abc",
    "123",
    "9876-5432", // 8 dígitos: antes virava 55 + 8 (10) e era recusado pelo tamanho
    "98765-4321", // 9 dígitos: antes virava 55 + 9 (11) e era recusado pelo tamanho
    null,
    undefined,
  ])("%j é recusado", (entrada) => {
    expect(telefoneLoginBR(entrada)).toBeNull();
  });

  // nenhuma conta antiga perde o acesso: TODA entrada que a regra antiga
  // aceitava (55 pelo prefixo e guarda de 12 dígitos) dá a mesma identidade
  it.each([...ENTRADAS, "123456789012", "351912345678", "12345678901234567890"])(
    "identidade igual à antiga quando a antiga aceitava: %j",
    (e) => {
      const antiga = antigoOtp(e);
      if (antiga.length >= 12) expect(telefoneLoginBR(e)).toBe(antiga);
    },
  );

  it("o que muda é só o que a regra antiga recusava", () => {
    for (const e of ENTRADAS) {
      const antiga = antigoOtp(e);
      const nova = telefoneLoginBR(e);
      if (antiga.length < 12 && nova !== null) {
        // só o DDD 55 sem DDI (10/11 dígitos começando com 55)
        expect(e.replace(/\D/g, "")).toMatch(/^55\d{8,9}$/);
      }
    }
  });

  it("antes, o DDD 55 sem DDI não passava na guarda do servidor (length < 12)", () => {
    expect(antigoOtp("55991234567")).toHaveLength(11);
    expect(telefoneLoginBR("55991234567")).toHaveLength(13);
  });

  it("número brasileiro comum: mesma identidade de antes (e-mail wa_<telefone>)", () => {
    for (const e of [
      "11987654321",
      "(11) 98765-4321",
      "5511987654321",
      "1134567890",
      "+55 21 3333-4444",
    ]) {
      expect(telefoneLoginBR(e)).toBe(antigoOtp(e));
    }
  });

  it("tela e servidor usam a mesma regra", async () => {
    const { readFileSync } = await import("node:fs");
    const otp = readFileSync("src/lib/auth-otp.functions.ts", "utf8");
    const tela = readFileSync("src/routes/login.tsx", "utf8");
    expect(otp.match(/telefoneLoginBR\(data\.phone\)/g)).toHaveLength(2);
    expect(otp).not.toMatch(/phone\.length < 12/);
    expect(tela).toContain("if (!telefoneLoginBR(waPhone)) {");
  });
});

/*
 * Envio de mensagem de avaliação (gancho de cron e resposta na tela), decisão
 * do orquestrador (2026-12-02): só número brasileiro válido.
 */
describe("envio de avaliação: telefoneEnvioBR", () => {
  it.each([
    ["11987654321", "5511987654321"],
    ["(11) 98765-4321", "5511987654321"],
    ["1134567890", "551134567890"],
    ["5511987654321", "5511987654321"],
    ["551134567890", "551134567890"],
    ["55991234567", "5555991234567"], // DDD 55 (RS)
    ["+55 (21) 3333-4444", "552133334444"],
  ])("%j vira %j", (entrada, saida) => {
    expect(telefoneEnvioBR(entrada)).toBe(saida);
  });

  it.each([
    "",
    "abc",
    "9876-5432",
    "351912345678",
    "+351 912 345 678",
    "12345678901234",
    "011987654321",
    "55011987654321",
    "5511987654321999",
  ])("%j é recusado", (entrada) => {
    expect(telefoneEnvioBR(entrada)).toBeNull();
  });

  it("é o 55 pelo tamanho, restrito a 55 + 10 ou 11 dígitos", () => {
    for (const e of ENTRADAS) {
      const t = comDdi55PeloTamanho(e);
      expect(telefoneEnvioBR(e)).toBe(t && /^55\d{10,11}$/.test(t) ? t : null);
    }
  });

  it("a resposta da avaliação na tela registra o motivo sem o número", async () => {
    const { readFileSync } = await import("node:fs");
    const aval = readFileSync("src/lib/review-notifications.functions.ts", "utf8");
    expect(aval).toContain('reason: temTelefone ? "invalid_phone" : "no_phone"');
    expect(aval).not.toMatch(/reason:[^\n]*profile\.phone/);
  });
});
