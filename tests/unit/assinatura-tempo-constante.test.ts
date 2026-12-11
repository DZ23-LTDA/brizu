import { beforeEach, describe, expect, it, vi } from "vitest";

const espiao = vi.hoisted(() => ({ chamadas: 0 }));

vi.mock("node:crypto", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:crypto")>();
  return {
    ...original,
    timingSafeEqual: (a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView) => {
      espiao.chamadas++;
      return original.timingSafeEqual(a, b);
    },
  };
});

const { iguaisEmTempoConstante, hmacSha256Hex, conferirAssinaturaStripe } =
  await import("@/lib/seguranca/assinatura.server");
const { timingSafeEqualStr } = await import("@/lib/quest/secrets.server");

beforeEach(() => {
  espiao.chamadas = 0;
});

describe("comparação de segredos em tempo constante", () => {
  it("valores iguais conferem, e a comparação passa pelo timingSafeEqual", () => {
    expect(iguaisEmTempoConstante("segredo-longo-123", "segredo-longo-123")).toBe(true);
    expect(espiao.chamadas).toBe(1);
  });

  it("um byte diferente no fim não confere, e também passa pelo timingSafeEqual", () => {
    expect(iguaisEmTempoConstante("segredo-longo-123", "segredo-longo-124")).toBe(false);
    expect(espiao.chamadas).toBe(1);
  });

  it("tamanhos diferentes devolvem false sem lançar", () => {
    expect(() => iguaisEmTempoConstante("curto", "bem-mais-comprido")).not.toThrow();
    expect(iguaisEmTempoConstante("curto", "bem-mais-comprido")).toBe(false);
  });

  it("vazio nunca confere, nem com outro vazio (segredo ausente não abre a porta)", () => {
    expect(iguaisEmTempoConstante("", "")).toBe(false);
    expect(iguaisEmTempoConstante("", "x")).toBe(false);
    expect(iguaisEmTempoConstante(new Uint8Array(), new Uint8Array())).toBe(false);
  });

  it("compara por bytes UTF-8, não por caracteres", () => {
    expect(iguaisEmTempoConstante("ação", "ação")).toBe(true);
    expect(iguaisEmTempoConstante("ação", "acao")).toBe(false);
  });

  it("o nome antigo de quest/secrets é a mesma implementação (não há uma segunda)", () => {
    expect(timingSafeEqualStr).toBe(iguaisEmTempoConstante);
  });
});

describe("HMAC-SHA256 (vetores do RFC 4231)", () => {
  it("caso 1", () => {
    expect(hmacSha256Hex(new Uint8Array(20).fill(0x0b), "Hi There")).toBe(
      "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
    );
  });

  it("caso 2", () => {
    expect(hmacSha256Hex("Jefe", "what do ya want for nothing?")).toBe(
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    );
  });
});

describe("assinatura da Stripe (uma verificação só, a do webhook e a do Connect)", () => {
  const segredo = "whsec_teste";
  const corpo = '{"id":"evt_1","type":"account.updated"}';
  const agora = 1_765_000_000_000;
  const t = String(agora / 1000);
  const v1 = hmacSha256Hex(segredo, `${t}.${corpo}`);

  it("assinatura certa e dentro da janela: ok", () => {
    expect(conferirAssinaturaStripe(corpo, `t=${t},v1=${v1}`, segredo, agora)).toBe("ok");
  });

  it("durante a troca de segredo, basta uma das v1 conferir", () => {
    const outra = hmacSha256Hex("whsec_antigo", `${t}.${corpo}`);
    expect(conferirAssinaturaStripe(corpo, `t=${t},v1=${outra},v1=${v1}`, segredo, agora)).toBe(
      "ok",
    );
  });

  it("corpo adulterado: invalida", () => {
    expect(
      conferirAssinaturaStripe(corpo.replace("evt_1", "evt_2"), `t=${t},v1=${v1}`, segredo, agora),
    ).toBe("invalida");
  });

  it("fora da janela de 5 minutos: expirada", () => {
    expect(conferirAssinaturaStripe(corpo, `t=${t},v1=${v1}`, segredo, agora + 301_000)).toBe(
      "expirada",
    );
  });

  it("t que não é número, sem v1, sem cabeçalho ou sem segredo: formato", () => {
    expect(conferirAssinaturaStripe(corpo, `t=abc,v1=${v1}`, segredo, agora)).toBe("formato");
    expect(conferirAssinaturaStripe(corpo, `t=${t}`, segredo, agora)).toBe("formato");
    expect(conferirAssinaturaStripe(corpo, null, segredo, agora)).toBe("formato");
    expect(conferirAssinaturaStripe(corpo, `t=${t},v1=${v1}`, "", agora)).toBe("formato");
  });

  it("toda v1 é comparada pelo timingSafeEqual (nenhum atalho com ===)", () => {
    espiao.chamadas = 0;
    conferirAssinaturaStripe(corpo, `t=${t},v1=${"0".repeat(64)},v1=${v1}`, segredo, agora);
    expect(espiao.chamadas).toBe(2);
  });
});
