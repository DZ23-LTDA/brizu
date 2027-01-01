import { describe, expect, it } from "vitest";
import {
  decidirConfirmacao,
  ID_DE_SESSAO,
  type SessaoDeCheckout,
} from "@/lib/financeiro/billing/confirmacao-do-checkout";

const LOJA = "00000000-0000-4000-8000-00000000000a";
const OUTRA = "00000000-0000-4000-8000-00000000000b";
const DONA = "00000000-0000-4000-8000-0000000000d0";

function sessao(p: Partial<SessaoDeCheckout> = {}): SessaoDeCheckout {
  return {
    status: "complete",
    payment_status: "paid",
    client_reference_id: DONA,
    metadata: { shop_id: LOJA, plan: "pro", price_id: "price_x" },
    created: Math.floor(Date.now() / 1000) - 60,
    ...p,
  };
}

const esperado = { loja: LOJA, usuario: DONA };

describe("decidirConfirmacao (TEC-11)", () => {
  it("concluída e paga, desta loja e desta pessoa: aprovado", () => {
    expect(decidirConfirmacao(sessao(), esperado)).toBe("aprovado");
  });

  it("o mesmo retorno duas vezes (evento duplicado): mesma resposta e nada muda na entrada", () => {
    // a decisão é pura: repetir a conferência da mesma sessão não aprova de novo
    // nada nem altera a sessão lida; o resultado é o mesmo nas duas vezes
    const lida = Object.freeze({
      ...sessao(),
      metadata: Object.freeze({ shop_id: LOJA, plan: "pro", price_id: "price_x" }),
    });
    const quem = Object.freeze({ ...esperado });
    const primeira = decidirConfirmacao(lida, quem);
    expect(decidirConfirmacao(lida, quem)).toBe(primeira);
    expect(primeira).toBe("aprovado");
    const pendente = Object.freeze(sessao({ status: "open", payment_status: "unpaid" }));
    expect(decidirConfirmacao(pendente, quem)).toBe(decidirConfirmacao(pendente, quem));
    expect(decidirConfirmacao(pendente, quem)).not.toBe("aprovado");
  });

  it("período de teste sem cobrança agora também é aprovado", () => {
    expect(decidirConfirmacao(sessao({ payment_status: "no_payment_required" }), esperado)).toBe(
      "aprovado",
    );
  });

  it("Pix Automático concluiu a sessão mas o dinheiro não caiu: processando", () => {
    expect(decidirConfirmacao(sessao({ payment_status: "unpaid" }), esperado)).toBe("processando");
  });

  it("sessão aberta ou expirada: não concluído, mesmo com payment_status estranho", () => {
    expect(decidirConfirmacao(sessao({ status: "open" }), esperado)).toBe("nao_concluido");
    expect(
      decidirConfirmacao(sessao({ status: "expired", payment_status: "paid" }), esperado),
    ).toBe("nao_concluido");
  });

  it("sessão de outra loja: não vinculado, ainda que paga", () => {
    expect(decidirConfirmacao(sessao({ metadata: { shop_id: OUTRA } }), esperado)).toBe(
      "nao_vinculado",
    );
    expect(decidirConfirmacao(sessao({ metadata: null }), esperado)).toBe("nao_vinculado");
    // pagamento da mesma loja que não é checkout de plano
    expect(decidirConfirmacao(sessao({ metadata: { shop_id: LOJA } }), esperado)).toBe(
      "nao_vinculado",
    );
  });

  it("sessão aberta por outra pessoa: não vinculado", () => {
    expect(decidirConfirmacao(sessao({ client_reference_id: "x" }), esperado)).toBe(
      "nao_vinculado",
    );
    expect(decidirConfirmacao(sessao({ client_reference_id: null }), esperado)).toBe(
      "nao_vinculado",
    );
  });

  it("sessão paga antiga (mais de 24 h) não é 'o pagamento de agora'", () => {
    const antiga = Math.floor(Date.now() / 1000) - 25 * 60 * 60;
    expect(decidirConfirmacao(sessao({ created: antiga }), esperado)).toBe("expirada");
    expect(decidirConfirmacao(sessao({ created: null }), esperado)).toBe("nao_vinculado");
  });

  it("id de sessão aceito só no formato da Stripe", () => {
    expect(ID_DE_SESSAO.test("cs_test_a1B2c3D4e5F6g7H8")).toBe(true);
    expect(ID_DE_SESSAO.test("cs_live_a1B2c3D4e5F6g7H8")).toBe(true);
    expect(ID_DE_SESSAO.test("{CHECKOUT_SESSION_ID}")).toBe(false);
    expect(ID_DE_SESSAO.test("cs_test_../../x")).toBe(false);
    expect(ID_DE_SESSAO.test("pi_123")).toBe(false);
  });
});
