/**
 * "Comprovante" da equipe (R62): o banco decide quem vê; sem permissão nada aparece; sem pagamento pela
 * internet a comanda fechada explica; falha oferece tentar de novo; compartilhar manda o texto.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...a: unknown[]) => rpc(...a) },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { ComprovanteDaEquipe } = await import("@/components/agenda/comprovante-da-equipe");

const UM = {
  numero: "C0FFEE12",
  pago_em: "2026-12-20T12:00:00Z",
  valor_centavos: 8000,
  estornado_centavos: 0,
  estorno_em_andamento_centavos: 1500,
  estado: "devolucao_em_andamento",
  metodo: "PIX",
  moeda: "BRL",
  tipo: "pagamento",
  estabelecimento: "Estúdio Lua",
  horario: "2026-12-30T17:00:00Z",
  fuso: "America/Sao_Paulo",
};

beforeEach(() => rpc.mockReset());
afterEach(() => cleanup());

describe("comprovante pela equipe", () => {
  it("sem permissão (null): nada aparece", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    const { container } = render(<ComprovanteDaEquipe appointmentId="ag" avisarSemOnline />);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("sem pagamento pela internet: explica só quando pedido", async () => {
    rpc.mockResolvedValue({ data: { comprovantes: [] }, error: null });
    render(<ComprovanteDaEquipe appointmentId="ag" avisarSemOnline />);
    expect(await screen.findByText(/maquininha não geram comprovante/i)).toBeTruthy();
    cleanup();
    const { container } = render(<ComprovanteDaEquipe appointmentId="ag" />);
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    expect(container.textContent).toBe("");
  });

  it("abre o mesmo conteúdo do cliente, com devolução em andamento, e compartilha o texto", async () => {
    rpc.mockResolvedValue({ data: { comprovantes: [UM] }, error: null });
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    render(<ComprovanteDaEquipe appointmentId="ag" />);
    fireEvent.click(await screen.findByRole("button", { name: "Comprovante" }));
    expect(await screen.findByText("Devolução em andamento")).toBeTruthy();
    expect(screen.getByText(/Não é nota fiscal/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Compartilhar" }));
    await waitFor(() => expect(share).toHaveBeenCalled());
    const texto = (share.mock.calls[0]![0] as { text: string }).text;
    expect(texto).toContain("Comprovante C0FFEE12");
    expect(texto).toContain("Devolução pedida: R$");
    expect(texto).toContain("Não é nota fiscal");
  });

  it("falha na leitura: diz e deixa tentar de novo", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "x" } });
    rpc.mockResolvedValue({ data: { comprovantes: [UM] }, error: null });
    render(<ComprovanteDaEquipe appointmentId="ag" />);
    fireEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByRole("button", { name: "Comprovante" })).toBeTruthy();
  });
});
