import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  excluir: vi.fn(),
  encerrar: vi.fn(),
  ler: vi.fn(),
  navegar: vi.fn(),
  sair: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: unknown) => ({ opcoes }),
  useNavigate: () => m.navegar,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: { signOut: m.sair } } }));
vi.mock("@/lib/plataforma/exclusao-de-conta.functions", () => ({
  excluirMinhaConta: m.excluir,
  meuPedidoDeExclusao: async () => ({ pendente: false }),
  desistirDaExclusao: vi.fn(),
}));
vi.mock("@/components/conta/antes-de-excluir", () => ({ AntesDeExcluir: () => null }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/lib/plataforma/suporte-na-conta.functions", () => ({
  encerrarSuporteDaMinhaConta: m.encerrar,
  suportesDaMinhaConta: m.ler,
}));

const { Route } = await import("@/routes/_authenticated/conta.excluir");
const Tela = (Route as unknown as { opcoes: { component: ComponentType } }).opcoes.component;
afterEach(cleanup);

describe("excluir a conta com o suporte dentro dela", () => {
  it("a recusa traz o botão que encerra, na mesma tela, e a exclusão segue depois", async () => {
    const acesso = {
      id: "s1",
      aberta: true,
      loja: null,
      motivo: "horário não salva",
      criada_em: "2026-12-26T12:00:00Z",
      vale_ate: "2026-12-26T12:30:00Z",
      encerrada_em: null,
    };
    m.ler.mockResolvedValueOnce([acesso]).mockResolvedValue([{ ...acesso, aberta: false }]);
    m.encerrar.mockResolvedValue({ ok: true });
    m.excluir
      .mockResolvedValueOnce({ resultado: "suporte_aberto" })
      .mockResolvedValue({ resultado: "excluida" });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Tela />
      </QueryClientProvider>,
    );
    fireEvent.change(await screen.findByLabelText(/Para confirmar/), {
      target: { value: "EXCLUIR" },
    });
    const excluir = screen.getByRole("button", { name: "Excluir minha conta" });
    fireEvent.click(excluir);
    expect((await screen.findByRole("alert")).textContent).toContain("a conta não foi excluída");
    fireEvent.click(await screen.findByRole("button", { name: "Encerrar o acesso do suporte" }));
    expect(await screen.findByText(/Acesso encerrado/)).toBeTruthy();
    expect(m.encerrar).toHaveBeenCalledWith({ data: { id: "s1" } });
    fireEvent.click(excluir);
    await waitFor(() => expect(m.navegar).toHaveBeenCalledWith({ to: "/" }));
  });
});
