import { afterEach, describe, expect, it, vi } from "vitest";
import { ErroConfigStripe, ambienteStripe, chaveDaStripe } from "@/lib/financeiro/stripe.server";

// Correção 2 (parte b): uma regra só para o ambiente e a chave da Stripe. Antes o
// checkout e o webhook liam só STRIPE_LIVE/SANDBOX_API_KEY e o Connect/cobrança
// lia STRIPE_SECRET_KEY primeiro: com só STRIPE_SECRET_KEY o Checkout abria e todo
// webhook voltava 400 (docs/deploy/cobranca-cliente-final.md). Sem gateway da
// Lovable: só chave secreta de verdade (sk_/rk_), sempre direto com a Stripe.

afterEach(() => vi.unstubAllEnvs());

function ambiente(v: Partial<Record<"ENV" | "SANDBOX" | "LIVE" | "SECRET", string>>) {
  vi.stubEnv("STRIPE_ENV", v.ENV ?? "");
  vi.stubEnv("STRIPE_SANDBOX_API_KEY", v.SANDBOX ?? "");
  vi.stubEnv("STRIPE_LIVE_API_KEY", v.LIVE ?? "");
  vi.stubEnv("STRIPE_SECRET_KEY", v.SECRET ?? "");
}

const codigo = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return e instanceof ErroConfigStripe ? e.code : `outro: ${String(e)}`;
  }
  return "sem erro";
};

describe("ambienteStripe", () => {
  it("STRIPE_ENV válido manda, sem diferenciar maiúsculas nem espaços", () => {
    ambiente({ ENV: " LIVE ", SANDBOX: "sk_test_a" });
    expect(ambienteStripe()).toBe("live");
    ambiente({ ENV: "sandbox", LIVE: "sk_live_a" });
    expect(ambienteStripe()).toBe("sandbox");
  });

  it("STRIPE_ENV inválido (ex.: 'prod') falha fechado em vez de escolher sozinho", () => {
    ambiente({ ENV: "producao", SECRET: "rk_live_x" });
    expect(codigo(() => ambienteStripe())).toBe("STRIPE_ENV_INVALID");
    ambiente({ ENV: "prod", LIVE: "sk_live_x" });
    expect(codigo(() => ambienteStripe())).toBe("STRIPE_ENV_INVALID");
  });

  it("sem STRIPE_ENV: deduz pelas chaves secretas; sem nenhuma, sandbox", () => {
    ambiente({ LIVE: "sk_live_a" });
    expect(ambienteStripe()).toBe("live");
    // o caso que quebrava: deploy só com STRIPE_SECRET_KEY de produção
    ambiente({ SECRET: "sk_live_plataforma" });
    expect(ambienteStripe()).toBe("live");
    ambiente({ SECRET: "sk_test_x" });
    expect(ambienteStripe()).toBe("sandbox");
    ambiente({});
    expect(ambienteStripe()).toBe("sandbox");
  });

  it("lê do env recebido, não do process.env (trava de segurança coerente)", () => {
    ambiente({ ENV: "live", LIVE: "sk_live_x" });
    expect(ambienteStripe({ STRIPE_ENV: "sandbox" })).toBe("sandbox");
    expect(chaveDaStripe("sandbox", { STRIPE_SANDBOX_API_KEY: "sk_test_y" })).toBe("sk_test_y");
  });
});

describe("ambiguidade e conflito: falha fechado, nunca escolhe conta ou produção sozinho", () => {
  it("sem STRIPE_ENV, chaves de teste E de produção: ambíguo, recusa", () => {
    ambiente({ SANDBOX: "sk_test_a", SECRET: "sk_live_b" });
    expect(codigo(() => ambienteStripe())).toBe("STRIPE_ENV_INVALID");
    ambiente({ SANDBOX: "sk_test_a", LIVE: "sk_live_b" });
    expect(codigo(() => ambienteStripe())).toBe("STRIPE_ENV_INVALID");
  });

  it("chave do ambiente e STRIPE_SECRET_KEY diferentes: conflito (seriam duas contas)", () => {
    ambiente({ ENV: "live", LIVE: "sk_live_contaA", SECRET: "sk_live_contaB" });
    expect(codigo(() => chaveDaStripe(ambienteStripe()))).toBe("STRIPE_KEY_CONFLICT");
    ambiente({ ENV: "sandbox", SANDBOX: "sk_test_a", SECRET: "sk_test_b" });
    expect(codigo(() => chaveDaStripe(ambienteStripe()))).toBe("STRIPE_KEY_CONFLICT");
  });

  it("as duas iguais (o deploy documentado): aceita", () => {
    ambiente({ ENV: "live", LIVE: "sk_live_mesma", SECRET: "sk_live_mesma" });
    expect(chaveDaStripe(ambienteStripe())).toBe("sk_live_mesma");
  });

  it("valor que não é chave secreta (ex.: chave de conexão de gateway): recusa, não cai na outra", () => {
    ambiente({ ENV: "live", LIVE: "conn_gateway_abc", SECRET: "sk_live_plataforma" });
    expect(codigo(() => chaveDaStripe("live"))).toBe("STRIPE_KEY_INVALID");
    ambiente({ ENV: "live", SECRET: "lixo" });
    expect(codigo(() => chaveDaStripe("live"))).toBe("STRIPE_KEY_INVALID");
  });
});

describe("chaveDaStripe: uma regra para todo cliente da Stripe", () => {
  it("usa a chave do ambiente; STRIPE_SECRET_KEY igual não atrapalha", () => {
    ambiente({ SANDBOX: "sk_test_a" });
    expect(chaveDaStripe("sandbox")).toBe("sk_test_a");
    ambiente({ LIVE: "sk_live_a", SECRET: "sk_live_a" });
    expect(chaveDaStripe("live")).toBe("sk_live_a");
  });

  it("sem a chave do ambiente, cai em STRIPE_SECRET_KEY (o caso que quebrava o webhook)", () => {
    ambiente({ SECRET: "sk_live_plataforma" });
    expect(chaveDaStripe(ambienteStripe())).toBe("sk_live_plataforma");
    ambiente({ SECRET: "rk_test_restrita" });
    expect(chaveDaStripe(ambienteStripe())).toBe("rk_test_restrita");
  });

  it("chave só na variável do OUTRO ambiente: trocada (nunca 'não configurada')", () => {
    ambiente({ ENV: "sandbox", LIVE: "sk_live_x" });
    expect(codigo(() => chaveDaStripe(ambienteStripe()))).toBe("STRIPE_KEY_ENV_MISMATCH");
    ambiente({ ENV: "live", SANDBOX: "sk_test_x" });
    expect(codigo(() => chaveDaStripe(ambienteStripe()))).toBe("STRIPE_KEY_ENV_MISMATCH");
  });

  it("lixo na variável do outro ambiente também é recusado (não fica ignorado)", () => {
    ambiente({ ENV: "sandbox", SANDBOX: "sk_test_ok", LIVE: "conn_gateway_x" });
    expect(codigo(() => chaveDaStripe("sandbox"))).toBe("STRIPE_KEY_INVALID");
  });

  it("sem nenhuma chave: erro de configuração com código estável", () => {
    ambiente({});
    expect(codigo(() => chaveDaStripe("sandbox"))).toBe("STRIPE_NOT_CONFIGURED");
    expect(codigo(() => chaveDaStripe("live"))).toBe("STRIPE_NOT_CONFIGURED");
  });

  it("recusa chave de outro ambiente (nunca cobra de verdade em sandbox)", () => {
    ambiente({ ENV: "sandbox", SANDBOX: "sk_live_trocada" });
    expect(codigo(() => chaveDaStripe(ambienteStripe()))).toBe("STRIPE_KEY_ENV_MISMATCH");
    ambiente({ ENV: "sandbox", SECRET: "rk_live_x" });
    expect(codigo(() => chaveDaStripe(ambienteStripe()))).toBe("STRIPE_KEY_ENV_MISMATCH");
    ambiente({ ENV: "live", LIVE: "sk_test_x" });
    expect(codigo(() => chaveDaStripe(ambienteStripe()))).toBe("STRIPE_KEY_ENV_MISMATCH");
  });
});
