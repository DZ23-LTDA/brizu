import { describe, expect, it, vi } from "vitest";

/*
 * Busca de Recebimentos (PLANO-BRIZU 2.3d): a tela mostra "Dinheiro", mas a
 * busca só comparava o código gravado ("cash"); "dinheiro" e "credito" (sem
 * acento) não achavam nada.
 */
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

const { listCustomerReceipts } = await import("@/lib/receivables.functions");

const LOJA = "00000000-0000-4000-8000-000000000001";
const COMANDAS = [
  {
    id: "1",
    status: "closed",
    total_cents: 100,
    payment_method: "cash",
    opened_at: "2026-12-08T10:00:00Z",
    closed_at: "2026-12-08T10:30:00Z",
    clients: { name: "Ana" },
  },
  {
    id: "2",
    status: "closed",
    total_cents: 200,
    payment_method: "credit",
    opened_at: "2026-12-08T11:00:00Z",
    closed_at: "2026-12-08T11:30:00Z",
    clients: { name: "Bruno" },
  },
  {
    id: "3",
    status: "closed",
    total_cents: 300,
    payment_method: "pix",
    opened_at: "2026-12-08T12:00:00Z",
    closed_at: "2026-12-08T12:30:00Z",
    clients: { name: "Débora" },
  },
];

function contexto() {
  return {
    userId: "dona",
    supabase: {
      from: (tabela: string) => {
        const q: Record<string, unknown> = {};
        for (const m of ["select", "eq", "gte", "order"]) q[m] = () => q;
        q.limit = () =>
          tabela === "shop_members" ? q : Promise.resolve({ data: COMANDAS, error: null });
        q.maybeSingle = () => Promise.resolve({ data: { shop_id: LOJA }, error: null });
        return q;
      },
    },
  };
}

const buscar = (search?: string) =>
  (
    listCustomerReceipts as unknown as (a: {
      data: { shopId: string; search?: string };
      context: unknown;
    }) => Promise<{ receipts: Array<{ id: string }> }>
  )({ data: { shopId: LOJA, search }, context: contexto() }).then((r) =>
    r.receipts.map((x) => x.id),
  );

describe("busca de recebimentos", () => {
  it.each([
    ["dinheiro", ["1"]],
    ["Dinheiro", ["1"]],
    ["cash", ["1"]],
    ["credito", ["2"]],
    ["Crédito", ["2"]],
    ["pix", ["3"]],
    ["debora", ["3"]],
    ["ana", ["1"]],
  ])("%j acha %j", async (termo, ids) => {
    expect(await buscar(termo)).toEqual(ids);
  });

  it("sem termo: todos", async () => {
    expect(await buscar()).toEqual(["1", "2", "3"]);
  });

  it("termo que não casa: nenhum", async () => {
    expect(await buscar("boleto")).toEqual([]);
  });
});
