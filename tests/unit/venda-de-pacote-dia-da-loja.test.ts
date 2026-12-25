import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Venda de pacote: a receita entra no dia da LOJA; sem ler o relógio dela, nada é vendido (antes de
// gravar), para não sobrar pacote sem lançamento nem lançamento no dia errado.
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

const { purchaseClientPackage } = await import("@/lib/financeiro/packages.functions");

const LOJA = "00000000-0000-4000-8000-000000000001";
const PACOTE = "00000000-0000-4000-8000-000000000002";
const CLIENTE = "00000000-0000-4000-8000-000000000003";

function vender(fuso: string | null) {
  const gravados: Array<[string, Record<string, unknown>]> = [];
  const supabase = {
    from: (tabela: string) => {
      const linha: Record<string, unknown> | null =
        tabela === "shops"
          ? fuso
            ? { timezone: fuso }
            : null
          : tabela === "service_packages"
            ? {
                id: PACOTE,
                name: "10 cortes",
                price_cents: 50000,
                validity_days: 90,
                total_sessions: 10,
                active: true,
                shop_id: LOJA,
              }
            : { id: `id-${tabela}` };
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "ilike"]) q[m] = () => q;
      q.insert = (l: Record<string, unknown>) => {
        gravados.push([tabela, l]);
        return q;
      };
      q.maybeSingle = q.single = () => Promise.resolve({ data: linha, error: null });
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(ok);
      return q;
    },
  };
  const venda = (
    purchaseClientPackage as unknown as (a: { data: unknown; context: unknown }) => Promise<unknown>
  )({
    data: { shopId: LOJA, clientId: CLIENTE, packageId: PACOTE },
    context: { supabase, userId: "u" },
  });
  return { venda, gravados };
}

beforeEach(() => {
  // 23:30 de 24/12 em Manaus; em Brasília já é 25/12
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-25T03:30:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("venda de pacote", () => {
  it.each([
    ["America/Manaus", "2026-12-24"],
    ["America/Sao_Paulo", "2026-12-25"],
  ])("%s: a receita entra em %s", async (fuso, dia) => {
    const { venda, gravados } = vender(fuso);
    await venda;
    expect(gravados.map(([t]) => t)).toEqual(["client_packages", "finance_entries"]);
    expect(gravados[1]![1]).toMatchObject({ entry_date: dia, amount_cents: 50000 });
  });

  it("sem o relógio da loja: pede para tentar de novo e não grava nada", async () => {
    const { venda, gravados } = vender(null);
    await expect(venda).rejects.toThrow("Tente de novo.");
    expect(gravados).toEqual([]);
  });
});
