import { describe, expect, it } from "vitest";
import { falhaAntesDaSessao } from "@/lib/financeiro/billing/pix-automatico";
import { ErroConfigStripe } from "@/lib/financeiro/stripe.server";

// Correção 2 (parte b), achado ALTO do Qwen: só configuração AUSENTE da Stripe
// pode virar "indisponível". Chave em conflito ou de outro ambiente é credencial
// errada e falha fechado (pode haver sessão anterior; outro meio cobraria em dobro).

describe("falhaAntesDaSessao × erros de configuração da Stripe", () => {
  it("configuração ausente: indisponível", () => {
    expect(falhaAntesDaSessao(new ErroConfigStripe("STRIPE_NOT_CONFIGURED", "x"))).toBe(
      "indisponivel",
    );
    expect(falhaAntesDaSessao(new Error("STRIPE_NOT_CONFIGURED"))).toBe("indisponivel");
  });

  it("chave em conflito ou de outro ambiente: erro real (null), nunca indisponível", () => {
    expect(falhaAntesDaSessao(new ErroConfigStripe("STRIPE_KEY_CONFLICT", "x"))).toBeNull();
    expect(falhaAntesDaSessao(new ErroConfigStripe("STRIPE_KEY_ENV_MISMATCH", "x"))).toBeNull();
  });

  it("chave malformada e ambiente inválido/ambíguo: erro real, nunca indisponível", () => {
    expect(falhaAntesDaSessao(new ErroConfigStripe("STRIPE_KEY_INVALID", "x"))).toBeNull();
    expect(falhaAntesDaSessao(new ErroConfigStripe("STRIPE_ENV_INVALID", "x"))).toBeNull();
    // o código que o billing usa ao reempacotar ambiente inválido também não passa
    expect(falhaAntesDaSessao(new Error("STRIPE_CONFIG_INVALID"))).toBeNull();
  });

  it("um objeto qualquer com o mesmo nome mas sem o código não passa", () => {
    expect(falhaAntesDaSessao({ name: "ErroConfigStripe" })).toBeNull();
  });
});
