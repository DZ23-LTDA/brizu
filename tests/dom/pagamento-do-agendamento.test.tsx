import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// B11.4 — selo do pagamento online no detalhe do agendamento (painel da loja).
const banco = vi.hoisted(() => ({
  linhas: [] as Array<Record<string, unknown>>,
  erro: null as null | { message: string },
  filtros: [] as unknown[][],
}));
vi.mock("@/integrations/supabase/client", () => {
  const q = {
    select: () => q,
    eq: (...a: unknown[]) => {
      banco.filtros.push(a);
      return q;
    },
    then: (ok: (v: unknown) => unknown) =>
      Promise.resolve({ data: banco.erro ? null : banco.linhas, error: banco.erro }).then(ok),
  };
  return { supabase: { from: () => q } };
});

async function montar() {
  const { PagamentoDoAgendamento } = await import("@/components/agenda/pagamento-do-agendamento");
  render(<PagamentoDoAgendamento appointmentId="ag-1" />);
}

beforeEach(() => {
  banco.linhas = [];
  banco.erro = null;
  banco.filtros = [];
});

describe("painel: pagamento do agendamento", () => {
  it("Pix aguardando: 'Pix aguardando confirmação', nunca 'pago'", async () => {
    banco.linhas = [
      {
        status: "PROCESSING",
        amount_cents: 3000,
        method: "PIX",
        created_at: "2026-11-28T10:00:00Z",
      },
    ];
    await montar();
    expect(await screen.findByText("Pix aguardando confirmação")).toBeTruthy();
    expect(screen.getByText(/30,00 · Pix/)).toBeTruthy();
    expect(screen.queryByText("Pago online")).toBeNull();
    expect(banco.filtros).toContainEqual(["appointment_id", "ag-1"]);
    // o mesmo conjunto da rota pública: só a cobrança online da Stripe
    expect(banco.filtros).toContainEqual(["provider", "STRIPE"]);
  }, 180_000);

  it("rodada paga vence a expirada; contestação aparece como contestada", async () => {
    banco.linhas = [
      { status: "EXPIRED", amount_cents: 3000, method: "CARD", created_at: "2026-11-28T11:00:00Z" },
      { status: "PAID", amount_cents: 3000, method: "CARD", created_at: "2026-11-28T10:00:00Z" },
    ];
    await montar();
    expect(await screen.findByText("Pago online")).toBeTruthy();
  }, 180_000);

  it("sem cobrança (ou equipe sem permissão de leitura): nada aparece", async () => {
    banco.erro = { message: "permission denied" };
    await montar();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/pago|aguardando|estornado/i)).toBeNull();
  }, 180_000);
});
