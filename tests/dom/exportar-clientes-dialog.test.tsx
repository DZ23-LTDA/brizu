import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  baixar: vi.fn(),
  sucesso: vi.fn(),
  sair: vi.fn(),
  navegar: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: mocks.rpc, auth: { signOut: mocks.sair } },
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navegar,
  useLocation: () => ({ pathname: "/admin/clientes" }),
}));
vi.mock("@/lib/comum/csv", async (original) => ({
  ...(await original<typeof import("@/lib/comum/csv")>()),
  baixarCsv: mocks.baixar,
}));
vi.mock("sonner", () => ({ toast: { success: mocks.sucesso, error: vi.fn() } }));

import { ExportarClientesDialog } from "@/components/admin/exportar-clientes-dialog";
import { donaDaLoja } from "@/lib/loja/gerencia-da-loja";

const CLIENTE = {
  nome: "Ana",
  telefone: "11912345678",
  email: null,
  aniversario: null,
  cliente_desde: "2026-01-02T12:00:00+00:00",
  aceita_ofertas: false,
};
let exportar: { data: unknown; error: unknown };
let feitas: { data: unknown; error: unknown };

function abrir() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ExportarClientesDialog shopId="loja" fuso="America/Sao_Paulo" />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Exportar" }));
}
const baixar = () => fireEvent.click(screen.getByRole("button", { name: "Baixar arquivo" }));

beforeEach(() => {
  exportar = { data: { quantidade: 1, clientes: [CLIENTE] }, error: null };
  feitas = { data: [], error: null };
  mocks.baixar.mockReset();
  mocks.sucesso.mockReset();
  mocks.rpc
    .mockReset()
    .mockImplementation(async (nome: string) =>
      nome === "brizu_exportar_clientes" ? exportar : feitas,
    );
});
afterEach(cleanup);

describe("exportar clientes", () => {
  it("abrir a janela não exporta nada; o botão baixa só os ativos", async () => {
    abrir();
    expect(await screen.findByText("Ninguém exportou clientes ainda.")).toBeTruthy();
    expect(mocks.rpc).not.toHaveBeenCalledWith("brizu_exportar_clientes", expect.anything());
    baixar();
    await waitFor(() => expect(mocks.baixar).toHaveBeenCalledTimes(1));
    expect(mocks.baixar.mock.calls[0]![1]).toContain("Ana;(11) 91234-5678");
    expect(mocks.rpc).toHaveBeenCalledWith("brizu_exportar_clientes", {
      _shop_id: "loja",
      _so_ativos: true,
    });
    expect(mocks.sucesso).toHaveBeenCalledWith("Arquivo gerado com 1 cliente.");
  });

  it("com os arquivados, pede todos", async () => {
    abrir();
    fireEvent.click(screen.getByRole("radio", { name: "Todos, com os arquivados" }));
    baixar();
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith("brizu_exportar_clientes", {
        _shop_id: "loja",
        _so_ativos: false,
      }),
    );
  });

  it("falha e lista vazia avisam e não baixam arquivo", async () => {
    exportar = { data: null, error: { code: "XX000", message: "registro indisponível" } };
    abrir();
    baixar();
    expect(await screen.findByRole("alert")).toBeTruthy();
    exportar = { data: { quantidade: 0, clientes: [] }, error: null };
    baixar();
    expect(await screen.findByText("Não há clientes para exportar com esta escolha.")).toBeTruthy();
    expect(mocks.baixar).not.toHaveBeenCalled();
  });

  it("login antigo: pede para entrar de novo, sai só deste aparelho e volta à mesma tela", async () => {
    exportar = { data: null, error: { code: "P0001", message: "LOGIN_RECENTE_NECESSARIO" } };
    mocks.sair.mockResolvedValue({ error: null });
    abrir();
    baixar();
    fireEvent.click(await screen.findByRole("button", { name: "Entrar de novo" }));
    await waitFor(() =>
      expect(mocks.navegar).toHaveBeenCalledWith({
        to: "/login",
        search: { redirect: "/admin/clientes" },
      }),
    );
    expect(mocks.sair).toHaveBeenCalledWith({ scope: "local" });
    expect(mocks.baixar).not.toHaveBeenCalled();
  });

  it("ATAQUE: no acesso do suporte nada é baixado, e a tela não manda entrar de novo", async () => {
    exportar = { data: null, error: { code: "PT403", message: "suporte_nao_pode" } };
    abrir();
    baixar();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "O acesso do suporte não permite fazer isso.",
    );
    expect(mocks.baixar).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /entrar de novo/i })).toBeNull();
  });

  it("mostra quem exportou, quando e quantos", async () => {
    feitas = {
      data: [
        {
          id: "1",
          quando: "2026-12-26T02:05:00+00:00",
          quem: "Dona Teste",
          filtro: "todos",
          quantidade: 2501,
        },
      ],
      error: null,
    };
    abrir();
    const item = await screen.findByText(/Dona Teste/);
    expect(item.textContent).toBe(
      "25/12/2026 às 23:05, Dona Teste: 2.501 clientes, com os arquivados",
    );
  });

  it("o botão é só da dona e da sócia DAQUELA loja", () => {
    const papel = (role: string, shopId = "loja") => [{ kind: "admin", shopId, role }];
    expect(donaDaLoja(papel("owner"), "loja")).toBe(true);
    expect(donaDaLoja(papel("owner", "outra"), "loja")).toBe(false);
    for (const p of ["admin", "manager", "reception"])
      expect(donaDaLoja(papel(p), "loja")).toBe(false);
  });
});
