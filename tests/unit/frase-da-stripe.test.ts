import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getStripeErrorMessage } from "@/lib/financeiro/stripe.server";
import { ehTextoDoBrizu } from "@/lib/comum/mensagem-de-erro";

/** R64: o que a Stripe escreve (inglês, às vezes com dado do cadastro) não chega à equipe. */
const registros: string[] = [];
beforeEach(() => {
  registros.length = 0;
  for (const nivel of ["error", "warn"] as const)
    vi.spyOn(console, nivel).mockImplementation((linha: string) => void registros.push(linha));
});
afterEach(() => vi.restoreAllMocks());

const PADRAO = "A Stripe não aceitou o pedido. Avise o suporte.";

describe("recusa da Stripe", () => {
  it.each([
    [{ code: "card_declined", decline_code: "insufficient_funds" }, /sem saldo/],
    [{ code: "card_declined", decline_code: "do_not_honor" }, /banco recusou/],
    [{ code: "card_declined", raw: { decline_code: "expired_card" } }, /vencido/],
    [{ code: "expired_card" }, /vencido/],
    [{ code: "authentication_required" }, /próprio cliente confirme/],
    [{ code: "payment_intent_authentication_failure" }, /não confirmou que era o cliente/],
    [{ raw: { code: "incorrect_cvc" } }, /código de segurança/],
    [{ code: "processing_error" }, /mais tarde/],
  ])("%j: a frase do motivo", (erro, frase) => {
    const lida = getStripeErrorMessage({ message: "Your card was declined.", ...erro });
    expect(lida).toMatch(frase);
    expect(ehTextoDoBrizu(lida)).toBe(true);
  });

  // cartão perdido ou roubado: a equipe não acusa ninguém no balcão
  it.each(["lost_card", "stolen_card", "fraudulent"])(
    "%s: só diz que o banco recusou",
    (motivo) => {
      expect(getStripeErrorMessage({ code: "card_declined", decline_code: motivo })).toMatch(
        /^O banco recusou o cartão\./,
      );
    },
  );

  it.each([
    [{ code: "resource_missing", message: "No such customer: 'cus_123'" }],
    [{ code: "toString", message: "x" }],
    [new Error("fetch failed")],
    ["texto solto"],
    [null],
    [{ message: { nome: "x" } }],
  ])("%j: a frase padrão", (erro) => {
    expect(getStripeErrorMessage(erro)).toBe(PADRAO);
  });

  it.each(["StripeConnectionError", "StripeAPIError", "StripeRateLimitError"])(
    "%s: pede para tentar de novo",
    (type) => {
      expect(getStripeErrorMessage({ type, message: "x" })).toBe(
        "A Stripe não respondeu agora. Tente de novo em instantes.",
      );
    },
  );

  it("o original fica no log, com máscara, e não na frase", () => {
    const frase = getStripeErrorMessage({
      code: "email_invalid",
      raw: { message: "Invalid email address: maria@exemplo.com" },
    });
    expect(frase).toBe(PADRAO);
    expect(registros.join()).toContain("email_invalid");
    expect(registros.join()).toContain("Invalid email address");
    expect(registros.join()).not.toContain("maria@");
  });
});
