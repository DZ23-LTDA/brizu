/**
 * Quem foi movido pelo atraso do profissional cancela sem taxa (1.267): a conta da equipe na agenda ouve o banco, que é
 * quem sabe do atraso. A regra do banco se prova em tests/sql/estou-atrasado.sql.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const banco = vi.hoisted(() => ({
  cobra: true as boolean | null,
  erro: null as null | { message: string },
  perguntas: [] as unknown[],
  horas: 3,
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b = {
      middleware: () => b,
      validator: () => b,
      handler: (h: (a: unknown) => unknown) => h,
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: {},
  requireSupabaseAuthOuSuporte: {},
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args: unknown) => {
      banco.perguntas.push([nome, args]);
      return {
        data: banco.cobra === null ? null : [{ cobra: banco.cobra, percentual: 50 }],
        error: banco.erro,
      };
    },
    from: (tabela: string) => {
      const linha =
        tabela === "appointments"
          ? {
              id: "atendimento-1",
              shop_id: "loja-1",
              price: 80,
              starts_at: new Date(Date.now() + banco.horas * 3_600_000).toISOString(),
            }
          : {
              enabled: true,
              free_window_hours: 24,
              partial_window_hours: 2,
              partial_percent: 50,
              no_show_percent: 100,
            };
      const q = {
        select: () => q,
        eq: () => q,
        single: async () => ({ data: linha, error: null }),
        maybeSingle: async () => ({ data: linha, error: null }),
      };
      return q;
    },
  },
}));
import { applyCancellationPolicy } from "@/lib/financeiro/revenue-protection.functions";

const calcular = () =>
  (applyCancellationPolicy as unknown as (a: unknown) => Promise<Record<string, unknown>>)({
    data: { appointmentId: "atendimento-1" },
    context: { userId: "u", supabase: { rpc: async () => ({ data: true, error: null }) } },
  });

beforeEach(() => {
  banco.cobra = true;
  banco.erro = null;
  banco.perguntas = [];
  banco.horas = 3;
});

describe("cancelar depois do atraso", () => {
  it("o banco diz que não cobra: sem taxa", async () => {
    banco.cobra = false;
    expect(await calcular()).toMatchObject({ percent: 0, amount: 0, tier: "free" });
    expect(banco.perguntas).toEqual([
      ["politica_de_cancelamento_do_agendamento", { _appointment_id: "atendimento-1" }],
    ]);
  });

  it("contraprova: sem atraso, a taxa da política continua", async () => {
    expect(await calcular()).toMatchObject({ percent: 50, amount: 40, tier: "partial" });
  });

  it("sem resposta do banco não mostra uma taxa que pode não valer", async () => {
    banco.cobra = null;
    banco.erro = { message: "fora do ar" };
    await expect(calcular()).rejects.toThrow();
  });

  it("dentro da janela gratuita nem pergunta", async () => {
    banco.horas = 48;
    expect(await calcular()).toMatchObject({ percent: 0, tier: "free" });
    expect(banco.perguntas).toEqual([]);
  });
});
