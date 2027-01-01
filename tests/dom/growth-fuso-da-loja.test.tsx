import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Consultor de crescimento: o dia da semana e a hora de cada atendimento são os da LOJA. Todos os
// horários de seg 09h a sáb 19h têm um atendimento, menos terça às 14h: é esse o mais ocioso.
const mocks = vi.hoisted(() => ({ fuso: "America/Manaus", atendimentos: [] as unknown[] }));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: ComponentType }) => ({ options: opcoes }),
}));
vi.mock("@/hooks/use-active-shop", () => {
  const loja = { id: "loja-a", timezone: mocks.fuso };
  return { useActiveShop: () => ({ shop: loja }) };
});
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: () => Promise.resolve({ data: [], error: null }),
    from: (tabela: string) => {
      const q: Record<string, unknown> = {};
      let pagina = 1;
      for (const m of ["select", "eq", "is", "gte", "order", "limit"]) q[m] = () => q;
      // o filtro `or` é o cursor da página seguinte: a segunda vem vazia
      q.or = () => {
        pagina = 2;
        return q;
      };
      q.then = (ok: (v: unknown) => unknown) =>
        Promise.resolve({
          data: tabela === "appointments" && pagina === 1 ? mocks.atendimentos : [],
          count: 0,
          error: null,
        }).then(ok);
      return q;
    },
  },
}));

const { Route } = await import("@/routes/_authenticated/admin/growth");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Consultor de crescimento no relógio da loja", () => {
  it("o horário mais ocioso é o de Manaus, não o de Brasília nem o do aparelho", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-20T15:00:00Z") });
    mocks.atendimentos = [];
    // semana de seg 14/12 a sáb 19/12, das 9h às 19h de Manaus (UTC-4)
    for (let dia = 14; dia <= 19; dia++)
      for (let hora = 9; hora < 20; hora++) {
        if (dia === 15 && hora === 14) continue;
        mocks.atendimentos.push({
          id: `${dia}-${hora}`,
          status: "completed",
          price: 50,
          starts_at: new Date(Date.UTC(2026, 11, dia, hora + 4)).toISOString(),
          ends_at: null,
          professional_id: null,
          service_id: null,
          client_id: null,
        });
      }
    render(<Pagina />);
    expect(await screen.findByText(/mais ocioso é ter às 14h \(0 agendamentos/)).toBeTruthy();
  });
});
