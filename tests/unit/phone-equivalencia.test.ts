import { describe, expect, it } from "vitest";
import {
  comDdi55PeloPrefixo,
  comDdi55PeloTamanho,
  paraContatoGoogle,
  soDigitos,
  temDddENumero,
} from "@/lib/phone";
import { linkWhatsApp, normalizePhone } from "@/lib/format";
import { mesclarContato, montarContato } from "@/lib/google-contatos.server";

/*
 * Correção 6 (telefone num lugar só): cada regra nova tem de dar EXATAMENTE o
 * que dava o código antigo no ponto em que foi trocada. As versões antigas
 * estão copiadas aqui, literalmente, de antes da troca.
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

// src/routes/api/public/hooks/review-requests.ts: telefone do cliente que
// pode faltar; o roteiro pula quando "!phone || phone.length < 10"
function antigoGanchoPula(phone: string | null | undefined): boolean {
  const p = phone?.replace(/\D/g, "");
  return !p || p.length < 10;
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
  it.each(ENTRADAS)("login por WhatsApp (DDI pelo prefixo): %j", (e) => {
    expect(comDdi55PeloPrefixo(e)).toBe(antigoOtp(e));
  });

  it.each(ENTRADAS)("lista de espera e avaliação (DDI pelo tamanho): %j", (e) => {
    expect(comDdi55PeloTamanho(e)).toBe(antigoPorTamanho(e));
  });

  it.each([...ENTRADAS, null])("contato do Google: %j", (e) => {
    expect(paraContatoGoogle(e)).toBe(antigoGoogle(e));
    const contato = montarContato({ name: "Ana", phone: e, email: null });
    const esperado = antigoGoogle(e);
    expect(contato.phoneNumbers).toEqual(esperado ? [{ value: esperado, type: "mobile" }] : []);
  });

  it.each([...ENTRADAS, null, undefined])("gancho de avaliação pula o mesmo: %j", (e) => {
    const p = soDigitos(e);
    expect(!p || p.length < 10).toBe(antigoGanchoPula(e));
    if (!antigoGanchoPula(e)) expect(p).toBe(e!.replace(/\D/g, ""));
  });

  it.each(ENTRADAS)("checagem do login (10 dígitos): %j", (e) => {
    expect(temDddENumero(e)).toBe(!(e.replace(/\D/g, "").length < 10));
  });

  it.each([...ENTRADAS, null, undefined])("link do WhatsApp e normalizePhone: %j", (e) => {
    expect(linkWhatsApp(e, "Olá, tudo bem?")).toBe(antigoLink(e, "Olá, tudo bem?"));
    expect(linkWhatsApp(e)).toBe(antigoLink(e));
    if (typeof e === "string") expect(normalizePhone(e)).toBe(e.replace(/\D/g, ""));
  });

  it("nulo e indefinido: DDI pelo tamanho lança e DDI pelo prefixo dá vazio, como antes", () => {
    for (const e of [null, undefined] as unknown as string[]) {
      expect(() => antigoPorTamanho(e)).toThrow(TypeError);
      expect(() => comDdi55PeloTamanho(e)).toThrow(TypeError);
      expect(comDdi55PeloPrefixo(e)).toBe(antigoOtp(e));
    }
    // falsos que não são string: o login antigo os tratava como vazio (`||`)
    for (const e of [0, false, ""] as unknown as string[]) {
      expect(comDdi55PeloPrefixo(e)).toBe(antigoOtp(e));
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
    const otp = readFileSync("src/lib/auth-otp.functions.ts", "utf8");
    expect(lista).toContain('comDdi55PeloTamanho(linha.clients?.phone ?? "")');
    expect(aval).toContain("profile?.phone ? comDdi55PeloTamanho(profile.phone) : null");
    expect(otp).toMatch(/phone: z\.string\(\)/);
    expect(otp.match(/comDdi55PeloPrefixo\(data\.phone\)/g)).toHaveLength(2);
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

describe("as divergências entre as regras continuam como estavam", () => {
  it("DDD 55 (RS) com 11 dígitos: o login não põe o 55; a lista de espera põe", () => {
    expect(comDdi55PeloPrefixo("55991234567")).toBe("55991234567");
    expect(comDdi55PeloTamanho("55991234567")).toBe("5555991234567");
  });

  it("número curto: o login põe o 55 em qualquer tamanho; a lista de espera recusa", () => {
    expect(comDdi55PeloPrefixo("98765-4321")).toBe("55987654321");
    expect(comDdi55PeloTamanho("98765-4321")).toBeNull();
  });
});
