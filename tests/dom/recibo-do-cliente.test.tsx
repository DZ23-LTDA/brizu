// @vitest-environment jsdom
/** Recibo na conta do cliente (item 1.170). */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const banco = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: banco.rpc } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ReciboDoCliente } from "@/components/app/recibo-do-cliente";
import { agendamentosComRecibo } from "@/lib/cliente/recibo";

const RESPOSTA = {
  estabelecimento: "Salão da Bia",
  razao_social: "Bia Beleza Ltda",
  cnpj: "11222333000181",
  fuso: "America/Sao_Paulo",
  comanda: {
    id: "abcdef12-0000-4000-8000-000000000000",
    closed_at: "2026-12-20T15:00:00Z",
    total_cents: 5000,
    discount_cents: 0,
    pago_online_cents: 0,
    payment_method: "pix",
    profissional: "Ana",
  },
  itens: [{ name: "Corte", quantity: 1, total_cents: 5000 }],
  devolucoes: [{ centavos: 700, forma: "cash" }],
  estornado_cents: 0,
  em_andamento_cents: 0,
};

function abrir() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ReciboDoCliente agendamentoId="ag-1" />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Recibo do atendimento" }));
}
const texto = () => (screen.getByRole("dialog").textContent ?? "").replace(/\s/g, " ");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("recibo na conta do cliente", () => {
  it("mostra o estabelecimento com CNPJ, os itens, a devolução e que não é nota fiscal", async () => {
    banco.rpc.mockResolvedValue({ data: RESPOSTA, error: null });
    abrir();
    await within(await screen.findByRole("dialog")).findByText("Total");
    const t = texto();
    expect(t).toContain("CNPJ: 11.222.333/0001-81");
    expect(t).toContain("Atendimento com Ana");
    expect(t).toContain("Pago no local (PIX)R$ 50,00Devolvido no local (Dinheiro)R$ 7,00");
    expect(t).not.toContain("Cliente:");
    expect(t).toContain("Não é nota fiscal.");
  });

  it("duas formas: R$ 30 pela internet e R$ 60 em dinheiro somam R$ 90, cada um na sua linha", async () => {
    banco.rpc.mockResolvedValue({
      data: {
        ...RESPOSTA,
        comanda: {
          ...RESPOSTA.comanda,
          total_cents: 9000,
          pago_online_cents: 3000,
          payment_method: "cash",
        },
        itens: [{ name: "Corte e barba", quantity: 1, total_cents: 9000 }],
        devolucoes: [],
      },
      error: null,
    });
    abrir();
    await within(await screen.findByRole("dialog")).findByText("Total");
    expect(texto()).toContain(
      "TotalR$ 90,00Pago pela internetR$ 30,00Pago no local (Dinheiro)R$ 60,00",
    );
  });

  it("sem recibo para esta conta: diz isso, sem inventar valores", async () => {
    banco.rpc.mockResolvedValue({ data: null, error: null });
    abrir();
    await screen.findByText(/Não encontramos o recibo/);
    expect(texto()).not.toContain("Total");
  });

  it("falha de leitura não é 'não há recibo'", async () => {
    banco.rpc.mockResolvedValue({ data: null, error: { message: "rede" } });
    abrir();
    await screen.findByText(/Não foi possível carregar o recibo/);
  });

  it("a lista pede em blocos de 100 e, se um falhar, não marca nenhum", async () => {
    const ids = Array.from({ length: 150 }, (_, i) => `a${i}`);
    banco.rpc.mockResolvedValueOnce({ data: ["a1"], error: null }).mockResolvedValueOnce({
      data: null,
      error: { message: "rede" },
    });
    expect((await agendamentosComRecibo(ids)).size).toBe(0);
    expect(banco.rpc).toHaveBeenCalledTimes(2);
  });
});
