/**
 * Botão de confirmação da ficha herdada (20261124003276): só aparece para quem pode, exige a conferência fora
 * do próprio número e permite desfazer.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: estado.rpc } }));

const { ConfirmacaoDoTitular } = await import("@/components/admin/confirmacao-do-titular");

const montar = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ConfirmacaoDoTitular fichaId="f1" fuso="America/Sao_Paulo" />
    </QueryClientProvider>,
  );
const resposta = (data: unknown) => ({ data, error: null });

beforeEach(() => estado.rpc.mockReset());

describe("confirmação do titular", () => {
  it("quem não pode confirmar não vê nada", async () => {
    estado.rpc.mockResolvedValue(resposta(null));
    const { container } = montar();
    await vi.waitFor(() => expect(estado.rpc).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("só confirma depois de marcar a conferência, e permite desfazer", async () => {
    estado.rpc.mockResolvedValueOnce(resposta({ restrita: true, confirmada_em: null }));
    estado.rpc.mockResolvedValueOnce(
      resposta({ restrita: false, confirmada_em: "2026-12-26T15:00:00Z" }),
    );
    montar();
    const botao = await screen.findByRole("button", { name: "Confirmar que é a mesma pessoa" });
    expect(screen.getByText(/nunca só por mensagem vinda deste mesmo número/)).toBeTruthy();
    expect((botao as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(botao);
    expect(await screen.findByRole("button", { name: "Desfazer a confirmação" })).toBeTruthy();
    expect(estado.rpc).toHaveBeenLastCalledWith("brizu_confirmar_titular_da_ficha", {
      _client: "f1",
    });
  });

  it("falha ao gravar avisa e não muda a tela", async () => {
    estado.rpc.mockResolvedValueOnce(resposta({ restrita: true, confirmada_em: null }));
    estado.rpc.mockResolvedValueOnce({ data: null, error: new Error("x") });
    montar();
    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar que é a mesma pessoa" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Não deu para gravar");
  });
});
