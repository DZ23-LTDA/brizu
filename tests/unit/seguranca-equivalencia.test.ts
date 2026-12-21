/**
 * M10-A, fecho da ressalva de segurança: o token do agendamento e as chaves de limite com o IP
 * passam a usar o HMAC único de seguranca/assinatura.server. O valor gerado tem de ser IGUAL byte a
 * byte ao de antes (as fórmulas antigas estão aqui, escritas à mão com crypto, e valores fixos
 * gerados por elas): trocar a derivação zeraria contadores de limite e invalidaria tokens em voo.
 */
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  hmacSha256Base64Url,
  hmacSha256Bytes,
  pseudonimo,
  pseudonimoDoIpPorDia,
} from "@/lib/seguranca/assinatura.server";
import {
  emitirTokenDoAgendamento,
  lerTokenDoAgendamento,
} from "@/lib/quest/token-agendamento.server";

// as fórmulas de ANTES (cópias das quatro chaves de limite e do token)
const antigoDoIp = (segredo: string, ip: string) =>
  createHmac("sha256", segredo).update(ip).digest("hex").slice(0, 32);
const antigoPorDia = (segredo: string, ip: string, dia: string) =>
  createHmac("sha256", segredo).update(`${dia}|${ip}`).digest("hex").slice(0, 32);

describe("pseudonimo: o HMAC do IP é igual ao de antes, byte a byte", () => {
  it("valores fixos gerados pela fórmula antiga", () => {
    expect(pseudonimo("segredo-a", "1.2.3.4")).toBe("b0dd60a537e9dfaf6878f6ebe973d93d");
    // segredo ausente vira "" no código (SUPABASE_SERVICE_ROLE_KEY || SB_… || ""): continua valendo
    expect(pseudonimo("", "203.0.113.7")).toBe("0ae66b1ca9efd7ef112dc60a755b2b97");
    expect(pseudonimoDoIpPorDia("1.2.3.4", new Date("2026-12-09T23:59:00Z"), "segredo-a")).toBe(
      "ae7d2315c4f72b71cb4a4049a70a98f8",
    );
    expect(pseudonimoDoIpPorDia("2001:db8::1", new Date("2026-12-09T00:00:00Z"), "segredô-ç")).toBe(
      "376addbe50ab875a312c192bb339c8d0",
    );
  });

  it.each([
    ["segredo-a", "1.2.3.4"],
    ["", "127.0.0.1"],
    ["segredô-ç", "2001:db8::1"],
    ["x".repeat(200), "unknown"],
  ])("igual à fórmula antiga: segredo %j, IP %j", (segredo, ip) => {
    expect(pseudonimo(segredo, ip)).toBe(antigoDoIp(segredo, ip));
    const agora = new Date("2026-12-09T15:30:00Z");
    expect(pseudonimoDoIpPorDia(ip, agora, segredo)).toBe(antigoPorDia(segredo, ip, "2026-12-09"));
  });

  it("muda com o dia, o IP e o segredo (e o dia vira à meia-noite UTC)", () => {
    const a = pseudonimoDoIpPorDia("1.2.3.4", new Date("2026-12-09T23:59:59Z"), "s");
    expect(a).toBe(pseudonimoDoIpPorDia("1.2.3.4", new Date("2026-12-09T00:00:00Z"), "s"));
    expect(a).not.toBe(pseudonimoDoIpPorDia("1.2.3.4", new Date("2026-12-10T00:00:00Z"), "s"));
    expect(a).not.toBe(pseudonimoDoIpPorDia("1.2.3.5", new Date("2026-12-09T12:00:00Z"), "s"));
    expect(a).not.toBe(pseudonimoDoIpPorDia("1.2.3.4", new Date("2026-12-09T12:00:00Z"), "t"));
    expect(a).toHaveLength(32);
  });
});

describe("HMAC único em bytes e em base64url", () => {
  it("é o mesmo digest do crypto", () => {
    const esperado = createHmac("sha256", "chave").update("dados").digest();
    expect(hmacSha256Bytes("chave", "dados").equals(esperado)).toBe(true);
    expect(hmacSha256Base64Url("chave", "dados")).toBe(esperado.toString("base64url"));
    // a chave pode ser binária (a do token é um digest)
    const chaveBin = createHmac("sha256", "base").update("rotulo").digest();
    expect(hmacSha256Base64Url(chaveBin, "v1.x")).toBe(
      createHmac("sha256", chaveBin).update("v1.x").digest("base64url"),
    );
  });
});

describe("token do agendamento: mesmo token de antes, e assinatura errada não passa", () => {
  const ambiente = { ...process.env };
  const POSSE = {
    agendamentoId: "11111111-1111-4111-8111-111111111111",
    lojaId: "22222222-2222-4222-8222-222222222222",
    clienteId: "33333333-3333-4333-8333-333333333333",
  };
  const AGORA = Date.parse("2026-11-28T12:00:00Z");
  // token gerado pela implementação ANTERIOR (createHmac e timingSafeEqual dentro do módulo)
  const TOKEN_DE_ANTES =
    "v1.eyJhIjoiMTExMTExMTEtMTExMS00MTExLTgxMTEtMTExMTExMTExMTExIiwicyI6IjIyMjIyMjIyLTIyMjItNDIyMi04MjIyLTIyMjIyMjIyMjIyMiIsImMiOiIzMzMzMzMzMy0zMzMzLTQzMzMtODMzMy0zMzMzMzMzMzMzMzMiLCJlIjoxNzk1ODc0NDAwfQ.l5UchvFLSf7LnP5pVF-Q_DFX8qrBRxpH7UBNGCsFtlU";

  beforeEach(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "chave-de-servico-de-teste";
  });
  afterEach(() => {
    process.env = { ...ambiente };
  });

  it("emite exatamente o token de antes, e ele ainda vale", () => {
    expect(emitirTokenDoAgendamento(POSSE, AGORA)).toBe(TOKEN_DE_ANTES);
    expect(lerTokenDoAgendamento(TOKEN_DE_ANTES, AGORA)).toMatchObject(POSSE);
  });

  const [v, dados, sig] = TOKEN_DE_ANTES.split(".") as [string, string, string];

  it("assinatura errada do MESMO tamanho: recusa", () => {
    const trocada = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
    expect(trocada).toHaveLength(sig.length);
    expect(lerTokenDoAgendamento([v, dados, trocada].join("."), AGORA)).toBeNull();
  });

  it.each([
    ["mais curta", sig.slice(0, -4)],
    ["mais longa", `${sig}AAAA`],
    ["vazia", ""],
    ["de um byte", "A"],
  ])("assinatura de tamanho diferente (%s): recusa sem lançar", (_nome, outra) => {
    expect(lerTokenDoAgendamento([v, dados, outra].join("."), AGORA)).toBeNull();
  });

  it("assinatura de outra chave: recusa", () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "outra-chave-de-servico";
    expect(lerTokenDoAgendamento(TOKEN_DE_ANTES, AGORA)).toBeNull();
  });
});
