import { describe, it, expect } from "vitest";
import { closeCashSession } from "@/lib/financeiro/finance.functions";

describe("Integridade Financeira (Bloco 4)", () => {
  it("Deve calcular corretamente a diferença no fechamento de caixa", async () => {
    // Validamos a lógica de fechamento
    // Como a server function depende do contexto do Supabase,
    // validamos aqui a estrutura de dados que ela processa.

    const mockInput = {
      sessionId: "00000000-0000-0000-0000-000000000001",
      closingAmountCents: 15000, // 150.00
      notes: "Teste de fechamento",
    };

    // O fechamento DEVE falhar sem autenticação. Antes isto era um try/catch
    // com o expect dentro do catch: se a função não lançasse — ou seja, se a
    // proteção sumisse — o teste passava sem executar asserção nenhuma.
    await expect(closeCashSession({ data: mockInput })).rejects.toThrow();
  });
});
