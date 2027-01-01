// @vitest-environment jsdom
// Comprovante do pagamento na conta do cliente: botão só quando existe, janela com os dados,
// estorno à vista, falha com tentar de novo e a frase da dona num lugar só.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...a: unknown[]) => rpc.fn(...a) },
}));

const { ComprovanteDoSinal } = await import("@/components/app/comprovante-do-sinal");
const { useAgendamentosComComprovante } = await import("@/hooks/use-agendamentos-com-comprovante");
const { AVISO_DO_COMPROVANTE } = await import("@/lib/cliente/comprovante");

const bom = {
  numero: "A1B2C3D4",
  pago_em: "2026-12-25T15:00:00Z",
  valor_centavos: 3000,
  tipo: "sinal",
  estornado_centavos: 0,
  estado: "pago",
  metodo: "PIX",
  moeda: "BRL",
  estabelecimento: "Estúdio Lua",
  servico: "Corte",
  horario: "2026-12-30T17:00:00Z",
};

beforeEach(() => {
  rpc.fn.mockReset();
});
afterEach(cleanup);

describe("ComprovanteDoSinal", () => {
  it("sem comprovante, nada aparece", () => {
    const { container } = render(<ComprovanteDoSinal agendamentoId="ag-1" disponivel={false} />);
    expect(container.innerHTML).toBe("");
    expect(rpc.fn).not.toHaveBeenCalled();
  });

  it("abre a janela com os dados e a frase única; nada é lido antes do toque", async () => {
    rpc.fn.mockResolvedValue({ data: { comprovantes: [bom] }, error: null });
    render(<ComprovanteDoSinal agendamentoId="ag-1" disponivel />);
    expect(rpc.fn).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /comprovante do pagamento/i }));
    await screen.findByText("A1B2C3D4");
    expect(screen.getByText("Estúdio Lua")).toBeTruthy();
    expect(screen.getByText("R$ 30,00")).toBeTruthy();
    expect(screen.getByText("Pix")).toBeTruthy();
    expect(screen.getByText("Corte")).toBeTruthy();
    expect(screen.getByText("Pago")).toBeTruthy();
    expect(screen.getByText(AVISO_DO_COMPROVANTE)).toBeTruthy();
    expect(screen.queryByText("Estornado")).toBeNull();
    expect(rpc.fn).toHaveBeenCalledTimes(1);
  });

  it("com razão social e CNPJ cadastrados: aparecem (CNPJ com máscara); sem cadastro, nenhuma linha", async () => {
    rpc.fn.mockResolvedValueOnce({
      data: {
        comprovantes: [{ ...bom, razao_social: "Lua Estética LTDA", cnpj: "11222333000181" }],
      },
      error: null,
    });
    const a = render(<ComprovanteDoSinal agendamentoId="ag-1" disponivel />);
    fireEvent.click(screen.getByRole("button", { name: /comprovante do pagamento/i }));
    await screen.findByText("Lua Estética LTDA");
    expect(screen.getByText("11.222.333/0001-81")).toBeTruthy();
    a.unmount();
    cleanup();
    rpc.fn.mockResolvedValueOnce({ data: { comprovantes: [bom] }, error: null });
    render(<ComprovanteDoSinal agendamentoId="ag-2" disponivel />);
    fireEvent.click(screen.getByRole("button", { name: /comprovante do pagamento/i }));
    await screen.findByText("A1B2C3D4");
    expect(screen.queryByText("Razão social")).toBeNull();
    expect(screen.queryByText("CNPJ")).toBeNull();
    expect(screen.queryByText(/não informado/i)).toBeNull();
  });

  it("estorno à vista: valor devolvido e situação", async () => {
    rpc.fn.mockResolvedValue({
      data: { comprovantes: [{ ...bom, estado: "estornado_em_parte", estornado_centavos: 1000 }] },
      error: null,
    });
    render(<ComprovanteDoSinal agendamentoId="ag-1" disponivel />);
    fireEvent.click(screen.getByRole("button", { name: /comprovante do pagamento/i }));
    await screen.findByText("Estornado em parte");
    expect(screen.getByText("Estornado")).toBeTruthy();
    expect(screen.getByText("R$ 10,00")).toBeTruthy();
  });

  it("falha mostra o aviso e tentar de novo lê outra vez", async () => {
    rpc.fn
      .mockResolvedValueOnce({ data: null, error: { message: "x" } })
      .mockResolvedValueOnce({ data: { comprovantes: [bom] }, error: null });
    render(<ComprovanteDoSinal agendamentoId="ag-1" disponivel />);
    fireEvent.click(screen.getByRole("button", { name: /comprovante do pagamento/i }));
    await screen.findByText("Não foi possível carregar o comprovante agora.");
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await screen.findByText("A1B2C3D4");
    expect(rpc.fn).toHaveBeenCalledTimes(2);
  });

  it("sem comprovante no banco (nulo) diz que não encontrou, sem inventar", async () => {
    rpc.fn.mockResolvedValue({ data: null, error: null });
    render(<ComprovanteDoSinal agendamentoId="ag-1" disponivel />);
    fireEvent.click(screen.getByRole("button", { name: /comprovante do pagamento/i }));
    await screen.findByText("Não encontramos o comprovante deste agendamento.");
  });

  it("outro agendamento no mesmo componente nunca mostra o comprovante do anterior", async () => {
    rpc.fn
      .mockResolvedValueOnce({ data: { comprovantes: [bom] }, error: null })
      .mockResolvedValueOnce({
        data: { comprovantes: [{ ...bom, numero: "ZZZZ9999" }] },
        error: null,
      });
    const { rerender } = render(<ComprovanteDoSinal agendamentoId="ag-1" disponivel />);
    fireEvent.click(screen.getByRole("button", { name: /comprovante do pagamento/i }));
    await screen.findByText("A1B2C3D4");
    rerender(<ComprovanteDoSinal agendamentoId="ag-2" disponivel />);
    await screen.findByText("ZZZZ9999");
    expect(screen.queryByText("A1B2C3D4")).toBeNull();
    expect(rpc.fn).toHaveBeenNthCalledWith(2, "brizu_comprovante_do_sinal", {
      _appointment_id: "ag-2",
    });
  });

  it("resposta atrasada do agendamento anterior não pinta o novo", async () => {
    let atrasada: (v: unknown) => void = () => {};
    rpc.fn.mockReturnValueOnce(new Promise((r) => (atrasada = r))).mockResolvedValueOnce({
      data: { comprovantes: [{ ...bom, numero: "ZZZZ9999" }] },
      error: null,
    });
    const { rerender } = render(<ComprovanteDoSinal agendamentoId="ag-1" disponivel />);
    fireEvent.click(screen.getByRole("button", { name: /comprovante do pagamento/i }));
    await waitFor(() => expect(rpc.fn).toHaveBeenCalledTimes(1));
    rerender(<ComprovanteDoSinal agendamentoId="ag-2" disponivel />);
    await screen.findByText("ZZZZ9999");
    await act(async () => atrasada({ data: { comprovantes: [bom] }, error: null }));
    expect(screen.queryByText("A1B2C3D4")).toBeNull();
    expect(screen.getByText("ZZZZ9999")).toBeTruthy();
  });

  it("dois pagamentos no mesmo agendamento: os dois aparecem, com a frase uma vez só", async () => {
    rpc.fn.mockResolvedValue({
      data: { comprovantes: [bom, { ...bom, numero: "ZZZZ9999", valor_centavos: 5000 }] },
      error: null,
    });
    render(<ComprovanteDoSinal agendamentoId="ag-1" disponivel />);
    fireEvent.click(screen.getByRole("button", { name: /comprovante do pagamento/i }));
    await screen.findByText("A1B2C3D4");
    expect(screen.getByText("ZZZZ9999")).toBeTruthy();
    expect(screen.getAllByText(/Não é nota fiscal/)).toHaveLength(1);
  });

  it("devolução pedida e não confirmada aparece como tal, com o valor", async () => {
    rpc.fn.mockResolvedValue({
      data: {
        comprovantes: [
          { ...bom, estado: "devolucao_em_andamento", estorno_em_andamento_centavos: 1500 },
        ],
      },
      error: null,
    });
    render(<ComprovanteDoSinal agendamentoId="ag-1" disponivel />);
    fireEvent.click(screen.getByRole("button", { name: /comprovante do pagamento/i }));
    expect(await screen.findByText("Devolução em andamento")).toBeTruthy();
    expect(screen.getByText("Devolução pedida")).toBeTruthy();
    expect(screen.queryByText("Pago")).toBeNull();
  });

  it("Imprimir chama a impressão do navegador", async () => {
    rpc.fn.mockResolvedValue({ data: { comprovantes: [bom] }, error: null });
    const imprimir = vi.spyOn(window, "print").mockImplementation(() => {});
    render(<ComprovanteDoSinal agendamentoId="ag-1" disponivel />);
    fireEvent.click(screen.getByRole("button", { name: /comprovante do pagamento/i }));
    await screen.findByText("A1B2C3D4");
    fireEvent.click(screen.getByRole("button", { name: /imprimir ou salvar em pdf/i }));
    expect(imprimir).toHaveBeenCalledTimes(1);
  });
});

function Lista({ ids }: { ids: string[] }) {
  const com = useAgendamentosComComprovante(ids);
  return <p data-testid="com">{[...com].sort().join(",")}</p>;
}

describe("useAgendamentosComComprovante", () => {
  it("uma leitura para a lista inteira", async () => {
    rpc.fn.mockResolvedValue({ data: ["b"], error: null });
    render(<Lista ids={["a", "b", "c"]} />);
    await waitFor(() => expect(screen.getByTestId("com").textContent).toBe("b"));
    expect(rpc.fn).toHaveBeenCalledTimes(1);
    expect(rpc.fn).toHaveBeenCalledWith("brizu_agendamentos_com_comprovante", {
      _ids: ["a", "b", "c"],
    });
  });

  it("lista vazia não lê", () => {
    render(<Lista ids={[]} />);
    expect(rpc.fn).not.toHaveBeenCalled();
  });

  it("falha na lista: tenta mais uma vez e o botão aparece quando a segunda dá certo", async () => {
    vi.useFakeTimers();
    try {
      rpc.fn
        .mockResolvedValueOnce({ data: null, error: { message: "x" } })
        .mockResolvedValueOnce({ data: ["a"], error: null });
      render(<Lista ids={["a"]} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(screen.getByTestId("com").textContent).toBe("");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3500);
      });
      expect(screen.getByTestId("com").textContent).toBe("a");
      expect(rpc.fn).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falha nas duas tentativas: a lista segue sem o botão, sem erro", async () => {
    vi.useFakeTimers();
    try {
      rpc.fn.mockResolvedValue({ data: null, error: { message: "x" } });
      render(<Lista ids={["a"]} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(screen.getByTestId("com").textContent).toBe("");
      expect(rpc.fn).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
