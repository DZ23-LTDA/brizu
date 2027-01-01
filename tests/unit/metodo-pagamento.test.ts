import { describe, expect, it } from "vitest";

import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";

// PLANO-BRIZU 2.3: Pagamentos e Recebimentos mostravam "Cash", "Credit", "Debit".
describe("rotuloMetodoPagamento", () => {
  it.each([
    ["cash", "Dinheiro"],
    ["pix", "PIX"],
    ["credit", "Crédito"],
    ["debit", "Débito"],
    ["online", "Pago online"],
    ["clube", "Clube"],
    ["pacote", "Pacote"],
    ["CASH", "Dinheiro"],
    [" debit ", "Débito"],
  ])("%j vira %j", (gravado, rotulo) => {
    expect(rotuloMetodoPagamento(gravado)).toBe(rotulo);
  });

  it("vazio ou ausente: Não informado", () => {
    expect(rotuloMetodoPagamento(null)).toBe("Não informado");
    expect(rotuloMetodoPagamento(undefined)).toBe("Não informado");
    expect(rotuloMetodoPagamento("  ")).toBe("Não informado");
  });

  it("valor desconhecido aparece como veio", () => {
    expect(rotuloMetodoPagamento("voucher")).toBe("voucher");
  });
});
