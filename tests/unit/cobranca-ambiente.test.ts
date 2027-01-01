import { afterEach, describe, expect, it, vi } from "vitest";

import { hmacSha256Hex } from "@/lib/seguranca/assinatura.server";
import { verifyWebhook } from "@/lib/financeiro/stripe.server";
import { platformFeeConfig } from "@/lib/financeiro/payments.server";
import { taxaDaPlataforma } from "@/lib/financeiro/cobranca-cliente.server";

/**
 * A6 (M10-A): a cobrança passou a ler o ambiente por lerAmbiente. Dinheiro e
 * assinatura de webhook não podem mudar com isso:
 * - o segredo do webhook da Stripe é usado BYTE A BYTE (nada é aparado);
 * - a taxa da plataforma dá o mesmo valor com a variável vazia ou ausente.
 */

afterEach(() => vi.unstubAllEnvs());

const CORPO = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });

function pedidoAssinado(segredo: string): Request {
  const t = Math.floor(Date.now() / 1000);
  const v1 = hmacSha256Hex(segredo, `${t}.${CORPO}`);
  return new Request("https://brizu.test/api/payments/webhook", {
    method: "POST",
    headers: { "stripe-signature": `t=${t},v1=${v1}` },
    body: CORPO,
  });
}

describe("segredo do webhook da Stripe: byte a byte", () => {
  it("segredo com espaço nas pontas vale como está (assinado com ele, passa)", async () => {
    vi.stubEnv("PAYMENTS_SANDBOX_WEBHOOK_SECRET", " whsec_com_espaco ");
    await expect(verifyWebhook(pedidoAssinado(" whsec_com_espaco "), "sandbox")).resolves.toEqual(
      JSON.parse(CORPO),
    );
  });

  it("assinado com a versão aparada do segredo: recusa (nada é aparado)", async () => {
    vi.stubEnv("PAYMENTS_SANDBOX_WEBHOOK_SECRET", " whsec_com_espaco ");
    await expect(verifyWebhook(pedidoAssinado("whsec_com_espaco"), "sandbox")).rejects.toThrow(
      /Invalid webhook signature/,
    );
  });

  it("produção lê o segredo de produção, não o de teste", async () => {
    vi.stubEnv("PAYMENTS_SANDBOX_WEBHOOK_SECRET", "whsec_teste");
    vi.stubEnv("PAYMENTS_LIVE_WEBHOOK_SECRET", "whsec_producao");
    await expect(verifyWebhook(pedidoAssinado("whsec_producao"), "live")).resolves.toBeTruthy();
    await expect(verifyWebhook(pedidoAssinado("whsec_teste"), "live")).rejects.toThrow(
      /Invalid webhook signature/,
    );
  });

  it.each([[""], ["   "]])("segredo vazio ou só espaços (%j): não configurado", async (valor) => {
    vi.stubEnv("PAYMENTS_SANDBOX_WEBHOOK_SECRET", valor);
    await expect(verifyWebhook(pedidoAssinado(valor), "sandbox")).rejects.toThrow(
      /PAYMENTS_SANDBOX_WEBHOOK_SECRET is not configured/,
    );
  });
});

describe("taxa da plataforma: vazio e ausente dão o mesmo valor", () => {
  const NOMES = ["PLATFORM_FEE_MODE", "PLATFORM_FEE_PERCENTAGE", "PLATFORM_FEE_FIXED_CENTS"];

  it.each([["ausente"], ["vazio"], ["só espaços"]])("modo %s: sem taxa", (caso) => {
    for (const n of NOMES) {
      if (caso === "ausente") vi.stubEnv(n, undefined);
      else vi.stubEnv(n, caso === "vazio" ? "" : "   ");
    }
    expect(platformFeeConfig()).toEqual({ type: "NONE" });
    expect(taxaDaPlataforma(10_000)).toBe(0);
  });

  it("modo configurado continua igual (percentual e fixo)", () => {
    vi.stubEnv("PLATFORM_FEE_MODE", "PERCENTAGE_FIXED");
    vi.stubEnv("PLATFORM_FEE_PERCENTAGE", "10");
    vi.stubEnv("PLATFORM_FEE_FIXED_CENTS", "50");
    expect(platformFeeConfig()).toEqual({
      type: "PERCENTAGE_FIXED",
      percentage: 10,
      fixedCents: 50,
    });
    expect(taxaDaPlataforma(10_000)).toBe(1_050);
  });

  it("modo inválido continua recusando a cobrança (null), não vira sem taxa", () => {
    vi.stubEnv("PLATFORM_FEE_MODE", "PERCENTUAL");
    expect(taxaDaPlataforma(10_000)).toBeNull();
  });
});
