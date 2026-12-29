import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const desfazer = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/lib/ausencia.functions", () => ({
  listarAusencias: async () => [
    {
      id: "a1",
      profissional_id: "p1",
      profissional: "Bia",
      tipo: "folga",
      situacao: "pedida",
      inicio: "2027-01-10T03:00:00Z",
      fim: "2027-01-11T03:00:00Z",
      motivo: null,
      minha: true,
      decide: false,
      marcados: 0,
    },
  ],
  desfazerAusencia: desfazer,
  decidirFolga: vi.fn(),
  naoVouHoje: vi.fn(),
  pedirFolga: vi.fn(),
}));

const { Ausencias } = await import("@/components/agenda/ausencias");

afterEach(cleanup);

it("o nome de Retirar pedido começa pelo texto visível e diz o período", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Ausencias shopId="loja" fuso="America/Sao_Paulo" propria="p1" />
    </QueryClientProvider>,
  );
  const botao = await screen.findByRole("button", { name: /^Retirar pedido de .*10\/01/ });
  expect(botao).toHaveTextContent(/^Retirar pedido$/);
  fireEvent.click(botao);
  await waitFor(() => expect(desfazer).toHaveBeenCalledWith({ data: { id: "a1" } }));
});
