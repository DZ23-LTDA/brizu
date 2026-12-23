import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  shop: { id: "shop-b" } as { id: string } | null,
  linhas: [] as Array<Record<string, unknown>>,
  rpc: vi.fn(),
  update: vi.fn(),
  toastOk: vi.fn(),
  toastErro: vi.fn(),
  selects: [] as string[],
  porLoja: {} as Record<string, Array<Record<string, unknown>>>,
  // carga que fica pendente por loja (para ver o intervalo da troca)
  segurar: {} as Record<string, Promise<unknown>>,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@/hooks/use-active-shop", () => ({ useActiveShop: () => ({ shop: mocks.shop }) }));
vi.mock("sonner", () => ({ toast: { success: mocks.toastOk, error: mocks.toastErro } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: mocks.rpc,
    from: () => {
      let loja = "";
      const consulta = {
        select: (colunas: string) => {
          mocks.selects.push(colunas);
          return consulta;
        },
        eq: (coluna: string, valor: string) => {
          if (coluna === "shop_id") loja = valor;
          return consulta;
        },
        order: () => consulta,
        limit: () =>
          mocks.segurar[loja] ??
          Promise.resolve({
            data: mocks.porLoja[loja] ?? mocks.linhas,
            error: null,
          }),
        // o authenticated não tem UPDATE em commissions: a tela não pode usá-lo
        update: mocks.update,
      };
      return consulta;
    },
  },
}));

await import("@/routes/_authenticated/admin/comissoes");

const comissao = (id: string, shop_id: string, status = "pending") => ({
  id,
  shop_id,
  professional_id: "prof-1",
  amount: 10,
  status,
  paid_at: null,
  created_at: "2026-12-01T12:00:00Z",
  professionals: { name: "Ana" },
});

describe("pagamento de comissões", () => {
  beforeEach(() => {
    mocks.shop = { id: "shop-b" };
    mocks.linhas = [comissao("c1", "shop-b"), comissao("c2", "shop-b")];
    mocks.rpc.mockReset();
    mocks.update.mockReset();
    mocks.toastOk.mockReset();
    mocks.toastErro.mockReset();
    mocks.selects = [];
    mocks.porLoja = {};
    mocks.segurar = {};
  });

  it("paga pela RPC autorizada, nunca por UPDATE direto, e avisa sem inventar contagem", async () => {
    mocks.rpc.mockResolvedValue({ data: [{ id: "c1", status: "paid" }], error: null });
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /Pagar tudo/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Registrar pagamento" }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(1));
    expect(mocks.rpc).toHaveBeenCalledWith("dz23_pay_commissions", {
      _commission_ids: ["c1", "c2"],
    });
    expect(mocks.update).not.toHaveBeenCalled();
    // a guarda "só linhas da loja atual" lê r.shop_id: a carga precisa trazê-lo
    expect(mocks.selects[0]).toMatch(/^\*|(^|[\s,])shop_id([\s,]|$)/);
    await waitFor(() =>
      expect(mocks.toastOk).toHaveBeenCalledWith("Pagamento registrado. A lista foi atualizada."),
    );
  });

  it("Pagar tudo que falha mantém a confirmação aberta com o aviso, e dá para tentar de novo", async () => {
    mocks.rpc
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ data: [{ id: "c1", status: "paid" }], error: null });
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /Pagar tudo/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Registrar pagamento" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Nenhuma comissão foi registrada");
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Registrar pagamento" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it("recusa da RPC (ex.: comissão cancelada) vira erro, sem aviso de sucesso", async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { message: "canceled commission cannot be paid" },
    });
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Pagar" }))[0]);
    await waitFor(() =>
      // o texto em inglês do banco nunca chega à tela
      expect(mocks.toastErro).toHaveBeenCalledWith(
        "Não foi possível pagar as comissões. Tente de novo.",
      ),
    );
    expect(mocks.toastOk).not.toHaveBeenCalled();
  });

  it("pagamento que termina depois da troca A→B não traz as comissões da A de volta", async () => {
    const daA = { ...comissao("a1", "shop-a"), professionals: { name: "Ana da A" } };
    const daB = { ...comissao("b1", "shop-b"), professionals: { name: "Bia da B" } };
    mocks.porLoja = { "shop-a": [daA], "shop-b": [daB] };
    mocks.shop = { id: "shop-a" };
    let terminar: (v: unknown) => void = () => {};
    mocks.rpc.mockReturnValue(new Promise((resolve) => (terminar = resolve)));

    const Tela = mocks.componente!;
    const { rerender } = render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /Pagar tudo/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Registrar pagamento" }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(1));

    // troca para a B com o pagamento da A ainda pendente
    mocks.shop = { id: "shop-b" };
    rerender(<Tela />);
    expect(await screen.findByText("Bia da B")).toBeInTheDocument();

    // o pagamento da A termina: o reload antigo (da A) não pode repovoar a tela
    terminar({ data: [{ id: "a1", status: "paid" }], error: null });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("Ana da A")).not.toBeInTheDocument();
    expect(screen.getByText("Bia da B")).toBeInTheDocument();
  });

  it("na troca A→B, nada da A fica visível enquanto a B carrega", async () => {
    const daA = { ...comissao("a1", "shop-a"), professionals: { name: "Ana da A" } };
    mocks.porLoja = { "shop-a": [daA] };
    mocks.segurar = { "shop-b": new Promise(() => {}) };
    mocks.shop = { id: "shop-a" };
    const Tela = mocks.componente!;
    const { rerender } = render(<Tela />);
    expect(await screen.findByText("Ana da A")).toBeInTheDocument();

    mocks.shop = { id: "shop-b" };
    rerender(<Tela />);
    expect(screen.queryByText("Ana da A")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Pagar/ })).not.toBeInTheDocument();
  });

  it("falha de rede no pagamento devolve o botão e avisa", async () => {
    mocks.rpc.mockRejectedValue(new TypeError("Failed to fetch"));
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Pagar" }))[0]);
    await waitFor(() =>
      expect(mocks.toastErro).toHaveBeenCalledWith(
        "Não foi possível falar com o servidor. Confira a lista e tente de novo.",
      ),
    );
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Pagar" })[0]).not.toBeDisabled(),
    );
    expect(mocks.toastOk).not.toHaveBeenCalled();
  });

  it("não manda à RPC id de linha que não é da loja atual", async () => {
    mocks.linhas = [comissao("c1", "shop-b"), comissao("velha-da-a", "shop-a")];
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /Pagar tudo/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Registrar pagamento" }));
    await waitFor(() =>
      expect(mocks.toastErro).toHaveBeenCalledWith(
        "A lista mudou de loja. Confira e tente de novo.",
      ),
    );
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
