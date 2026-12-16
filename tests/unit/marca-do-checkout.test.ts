import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));

import {
  corpoAlternativo,
  marcaDoCheckout,
  recusaDaMarca,
} from "@/lib/financeiro/cobranca-cliente.server";

describe("corpoAlternativo (Stripe recusou algo que não muda o dinheiro)", () => {
  const base = {
    mode: "payment" as const,
    payment_method_types: ["card" as const, "pix" as const],
    payment_method_options: { pix: { expires_after_seconds: 1800 } },
    line_items: [
      {
        quantity: 1,
        price_data: { currency: "brl", unit_amount: 6000, product_data: { name: "S" } },
      },
    ],
    payment_intent_data: { on_behalf_of: "acct_x", transfer_data: { destination: "acct_x" } },
    branding_settings: marcaDoCheckout("https://brizu.com.br", "Loja"),
  };
  const erroMarca = {
    statusCode: 400,
    param: "branding_settings[logo][url]",
    message: "Invalid image",
  };

  it("marca recusada: mesmo corpo sem branding_settings, chave nova sem-marca", () => {
    expect(recusaDaMarca(erroMarca)).toBe(true);
    const r = corpoAlternativo(base, erroMarca);
    expect(r?.sufixo).toBe("sem-marca");
    const { branding_settings: _b, ...semMarca } = base;
    expect(r?.params).toEqual(semMarca);
  });

  it("Pix recusado: só cartão, marca mantida", () => {
    const r = corpoAlternativo(base, { statusCode: 400, param: "payment_method_options[pix]" });
    expect(r?.sufixo).toBe("cartao");
    expect(r?.params.payment_method_types).toEqual(["card"]);
    expect(r?.params.branding_settings).toEqual(base.branding_settings);
  });

  it("outros erros (ou marca já retirada): nenhuma troca", () => {
    expect(corpoAlternativo(base, { statusCode: 400, param: "line_items" })).toBeNull();
    expect(corpoAlternativo(base, { statusCode: 500, message: "branding" })).toBeNull();
    const { branding_settings: _b, ...semMarca } = base;
    expect(corpoAlternativo({ ...semMarca, payment_method_types: ["card"] }, erroMarca)).toBeNull();
  });
});

// A conta da plataforma na Stripe é compartilhada com outros sites: o nome, as
// cores, o ícone e o logo do Checkout vêm da sessão (branding_settings), nunca do
// painel da Stripe. Campo omitido herdaria a marca da conta.
describe("marcaDoCheckout", () => {
  it("em produção: nome da loja, cores do Brizu, ícone e logo por https", () => {
    expect(marcaDoCheckout("https://brizu.com.br", "Studio Bela Forma")).toEqual({
      display_name: "Studio Bela Forma",
      background_color: "#F7F4EF",
      button_color: "#141B2D",
      icon: { type: "url", url: "https://brizu.com.br/brand/icon-512.png" },
      logo: { type: "url", url: "https://brizu.com.br/brand/icon-512.png" },
    });
  });

  it("fora de https (máquina local): nome e cores, sem imagem que a Stripe não alcança", () => {
    expect(marcaDoCheckout("http://localhost:3100", "Studio Bela Forma")).toEqual({
      display_name: "Studio Bela Forma",
      background_color: "#F7F4EF",
      button_color: "#141B2D",
    });
  });

  it("sem nome da loja: Brizu; nome longo é cortado", () => {
    expect(marcaDoCheckout("http://localhost:3100", null).display_name).toBe("Brizu");
    expect(marcaDoCheckout("http://localhost:3100", "   ").display_name).toBe("Brizu");
    expect(marcaDoCheckout("http://localhost:3100", "x".repeat(300)).display_name).toHaveLength(
      100,
    );
  });
});
