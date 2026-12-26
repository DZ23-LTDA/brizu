import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/** R64: em Perfil, quem deixou de ser a dona baixa as próprias faturas. */
const ler = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start", () => ({ useServerFn: <T,>(fn: T) => fn }));
vi.mock("@/lib/financeiro/billing/faturas-anteriores.functions", () => ({
  faturasAnteriores: ler,
}));
const { CartaoFaturasAnteriores } = await import("@/components/conta/cartao-faturas-anteriores");

afterEach(cleanup);
const abrir = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CartaoFaturasAnteriores />
    </QueryClientProvider>,
  );
const nada = { faturas: [], falhou: false, comOSuporte: false, incompleta: false };

describe("Faturas de assinaturas anteriores", () => {
  it("lista data e valor, com o PDF nomeado para o leitor de tela", async () => {
    ler.mockResolvedValue({
      ...nada,
      faturas: [
        { id: "in_1", quando: "2026-12-10T15:00:00Z", valorCentavos: 10990, pdf: "https://pdf/1" },
      ],
    });
    abrir();
    const link = await screen.findByRole("link", { name: "Baixar a fatura de 10/12/2026" });
    expect(link.getAttribute("href")).toBe("https://pdf/1");
    expect(document.body.textContent).toMatch(/R\$\s109,90/);
  });

  it("lista cortada: avisa que há mais e por onde pedir", async () => {
    ler.mockReset().mockResolvedValue({ ...nada, incompleta: true });
    abrir();
    expect(await screen.findByText(/Há faturas mais antigas.*suporte/)).toBeTruthy();
  });

  it("para quem não tem nenhuma, nada aparece", async () => {
    ler.mockReset().mockResolvedValue(nada);
    const { container } = abrir();
    await vi.waitFor(() => expect(ler).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("falhou: avisa e deixa tentar de novo", async () => {
    ler.mockReset().mockResolvedValue({ ...nada, falhou: true });
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
    await vi.waitFor(() => expect(ler).toHaveBeenCalledTimes(2));
  });
});
