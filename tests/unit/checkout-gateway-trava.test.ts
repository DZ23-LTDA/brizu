import { afterEach, describe, expect, it, vi } from "vitest";

// cliente admin falso: a trava tem de agir ANTES de qualquer acesso ao banco
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: new Proxy(
    {},
    {
      get() {
        throw new Error("não devia tocar no banco");
      },
    },
  ),
}));

const antes = process.env["CHECKOUT_GATEWAY"];
afterEach(() => {
  if (antes === undefined) delete process.env["CHECKOUT_GATEWAY"];
  else process.env["CHECKOUT_GATEWAY"] = antes;
});

describe("um meio por vez — trava no servidor (tela e API)", () => {
  it("Woovi recusa com a Stripe ativa (padrão, sem variável)", async () => {
    delete process.env["CHECKOUT_GATEWAY"];
    const billing = await import("@/lib/quest/billing.server");
    await expect(billing.createPixCharge("loja-1", "pro_monthly", "k1")).rejects.toThrow(
      "GATEWAY_INATIVO",
    );
  });

  it("Woovi recusa com CHECKOUT_GATEWAY=stripe", async () => {
    process.env["CHECKOUT_GATEWAY"] = "stripe";
    const billing = await import("@/lib/quest/billing.server");
    await expect(billing.createPixCharge("loja-1", "pro_monthly", "k2")).rejects.toThrow(
      "GATEWAY_INATIVO",
    );
  });

  it("Stripe (API) recusa com CHECKOUT_GATEWAY=woovi", async () => {
    process.env["CHECKOUT_GATEWAY"] = "woovi";
    const billing = await import("@/lib/quest/billing.server");
    await expect(billing.createStripeCheckout("loja-1", "pro_monthly", "u1")).rejects.toThrow(
      "GATEWAY_INATIVO",
    );
  });
});
