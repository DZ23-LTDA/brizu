// @vitest-environment jsdom
/** Comprovante da sessão de pacote no atendimento da Agenda: quem o banco recusa não vê botão. */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const banco = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: banco.rpc } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { SessaoDaEquipe } from "@/components/agenda/sessao-da-equipe";

function montar() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SessaoDaEquipe agendamentoId="ag-1" />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("comprovante da sessão para a equipe", () => {
  it("há comprovante: mostra o botão", async () => {
    banco.rpc.mockResolvedValue({ data: true, error: null });
    montar();
    await screen.findByRole("button", { name: "Comprovante da sessão" });
    expect(banco.rpc).toHaveBeenCalledWith("brizu_ha_sessao_pela_equipe", {
      _appointment_id: "ag-1",
    });
  });

  it("o banco responde que não (profissional, estranho, devolvida, já no recibo): nada aparece", async () => {
    banco.rpc.mockResolvedValue({ data: false, error: null });
    montar();
    await waitFor(() => expect(banco.rpc).toHaveBeenCalled());
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("falha de leitura é dita", async () => {
    banco.rpc.mockResolvedValue({ data: null, error: { message: "rede" } });
    montar();
    await screen.findByText(/Não foi possível conferir o comprovante/);
  });
});
