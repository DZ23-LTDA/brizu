import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client.server", async () => {
  const { makeSupabaseMock } = await import("../setup/supabase-mock");
  // mock único em modo estrito, sem tabelas: qualquer acesso ao banco falharia
  return { supabaseAdmin: makeSupabaseMock({}, { gravar: true }) };
});
vi.mock("@/lib/infra/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { listPlans } from "@/lib/financeiro/billing.server";

/*
 * O intervalo de cada opção de plano corresponde ao ciclo do código do plano
 * (antes o mensal saía como "sixMonth" e o semestral como "month").
 */
describe("opções de plano", () => {
  it("cada ciclo com o intervalo certo", () => {
    const esperado: Record<string, string> = {
      monthly: "month",
      sixMonth: "sixMonth",
      yearly: "year",
    };
    const opcoes = listPlans();
    expect(opcoes.length).toBeGreaterThan(0);
    for (const o of opcoes) {
      const ciclo = o.planCode.split("_").pop()!;
      expect(o.interval, o.planCode).toBe(esperado[ciclo]);
      // os três ciclos aceitam Pix (o anual também, decisão de 2026-11-25)
      expect(o.methods, o.planCode).toContain("PIX");
    }
  });

  it("o valor de cada opção é o do catálogo da Stripe", async () => {
    const { priceFor } = await import("@/data/stripe-catalog");
    const ciclo: Record<string, "monthly" | "sixMonth" | "annual"> = {
      monthly: "monthly",
      sixMonth: "sixMonth",
      yearly: "annual",
    };
    for (const o of listPlans()) {
      const [tier, c] = o.planCode.split("_") as [string, string];
      expect(o.amountCents, o.planCode).toBe(priceFor(tier as never, ciclo[c]).amountCents);
    }
  });
});
