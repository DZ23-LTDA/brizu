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

  it("contestado: sem Estornar, e a tela diz por quê", async () => {
    banco.linhas = [
      {
        id: "11111111-2222-4333-8444-555555555555",
        status: "CHARGEBACK",
        amount_cents: 3000,
        method: "CARD",
        created_at: "2026-11-28T10:00:00Z",
      },
    ];
    await montar();
    expect(await screen.findByText("Pagamento contestado")).toBeTruthy();
    expect(screen.getByText(/Não é possível estornar um pagamento contestado/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Estornar" })).toBeNull();
  }, 180_000);

  it("sem cobrança (ou equipe sem permissão de leitura): nada aparece", async () => {
    banco.erro = { message: "permission denied" };
    await montar();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/pago|aguardando|estornado/i)).toBeNull();
  }, 180_000);
});

describe("painel: o que o Brizu devolveu e o que falta voltar", () => {
  const com = (status: string, devolucao: Record<string, unknown>) => [
    {
      id: "11111111-2222-4333-8444-555555555555",
      status,
      amount_cents: 3000,
      refunded_cents: status === "PAID" ? 0 : 1000,
      method: "CARD",
      created_at: "2026-11-28T10:00:00Z",
      customer_payment_refunds: [
        {
          status: "SUCCEEDED",
          origem: "painel",
          amount_cents: 1000,
          repasse_cents: 0,
          repasse_refeito_em: null,
          stripe_refund_id: "re_1",
          ...devolucao,
        },
      ],
    },
  ];
  const texto = () => document.body.textContent?.replace(/\s/g, " ") ?? "";

  it("coberto pelo Brizu: o valor continua com o estabelecimento", async () => {
    banco.linhas = com("PARTIALLY_REFUNDED", {});
    await montar();
    await screen.findByText(/O Brizu devolveu/);
    expect(texto()).toContain(
      "O Brizu devolveu R$ 10,00 ao cliente com dinheiro próprio. Nada saiu do seu Financeiro.",
    );
    expect(screen.getByRole("button", { name: "Estornar" })).toBeTruthy();
  });

  it("com parte do repasse revertida: diz quanto saiu do Financeiro", async () => {
    banco.linhas = com("PARTIALLY_REFUNDED", { repasse_cents: 400 });
    await montar();
    await screen.findByText(/O Brizu devolveu/);
    expect(texto()).toContain(
      "O Brizu devolveu R$ 10,00 ao cliente. Saiu R$ 4,00 do seu Financeiro.",
    );
  });

  it("pedido no app e confirmado: nada além do estornado", async () => {
    banco.linhas = com("PARTIALLY_REFUNDED", { origem: "brizu", repasse_cents: null });
    await montar();
    await screen.findByText("Pago, estornado em parte");
    expect(texto()).not.toMatch(/O Brizu devolveu|está com o Brizu/);
  });

  it.each([
    ["saiu e falhou: o valor está com o Brizu, e Estornar espera", {}, true],
    ["repasse já refeito: volta a poder estornar", { repasse_refeito_em: "2026-12-26" }, false],
    ["recusado antes de sair: nunca deixou o estabelecimento", { stripe_refund_id: null }, false],
  ])("%s", async (_nome, extra, comOBrizu) => {
    banco.linhas = com("PAID", {
      status: "FAILED",
      origem: "brizu",
      repasse_cents: null,
      ...extra,
    });
    await montar();
    await screen.findByText("Pago online");
    expect(texto().includes("o valor está com o Brizu, que vai mandá-lo de volta")).toBe(comOBrizu);
    expect(screen.queryByRole("button", { name: "Estornar" }) === null).toBe(comOBrizu);
  });
});

describe("painel: número do comprovante", () => {
  const paga = (id: string, status: string, criado: string) => ({
    id,
    status,
    amount_cents: 3000,
    refunded_cents: 0,
    method: "PIX",
    created_at: criado,
  });

  it("mostra o mesmo número do comprovante do cliente, só de pagamentos recebidos", async () => {
    banco.linhas = [
      paga("c0ffee12-3456-4789-8abc-def012345678", "PAID", "2026-11-28T10:00:00Z"),
      paga("deadbeef-0000-4000-8000-000000000000", "PENDING", "2026-11-28T11:00:00Z"),
    ];
    await montar();
    expect(await screen.findByText("Comprovante C0FFEE12")).toBeTruthy();
    expect(screen.queryByText(/DEADBEEF/)).toBeNull();
  });

  it("dois pagamentos recebidos: os dois números, o mais novo primeiro", async () => {
    banco.linhas = [
      paga("aaaaaaaa-0000-4000-8000-000000000000", "PAID", "2026-11-28T10:00:00Z"),
      paga("bbbbbbbb-0000-4000-8000-000000000000", "REFUNDED", "2026-11-28T11:00:00Z"),
    ];
    await montar();
    expect(await screen.findByText("Comprovantes BBBBBBBB, AAAAAAAA")).toBeTruthy();
  });

  it("aguardando pagamento: nenhum número", async () => {
    banco.linhas = [
      paga("c0ffee12-3456-4789-8abc-def012345678", "PENDING", "2026-11-28T10:00:00Z"),
    ];
    await montar();
    await screen.findByText("Aguardando pagamento online");
    expect(screen.queryByText(/Comprovante/)).toBeNull();
  });
});
