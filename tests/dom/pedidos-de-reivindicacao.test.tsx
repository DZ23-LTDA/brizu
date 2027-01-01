import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* A fila da plataforma (20261124003632): o que aparece, o que exige antes de decidir e o que diz depois. */
const servidor = vi.hoisted(() => ({ listar: vi.fn(), decidir: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/plataforma/reivindicacoes.functions", () => ({
  listarPedidosDeReivindicacao: servidor.listar,
  decidirPedidoDeReivindicacao: servidor.decidir,
}));

const { PedidosDeReivindicacao } = await import("@/components/platform/pedidos-de-reivindicacao");

const pedido = {
  id: "00000000-0000-4000-8000-00000000000a",
  criado_em: "2026-12-30T12:00:00Z",
  mensagem: "Sou a dona desde 2020.",
  ramos: ["barbearia"],
  email: "pessoa@exemplo.invalid",
  email_confirmado: true,
  nome: "Barbearia Exemplo",
  slug: "barbearia-exemplo",
  cidade: "Cidade",
  uf: "ZZ",
  telefone: "+5561900000000",
};

function montar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <PedidosDeReivindicacao />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  servidor.listar.mockReset().mockResolvedValue([pedido]);
  servidor.decidir.mockReset().mockResolvedValue({ resultado: "aprovado" });
});

describe("pedidos de reivindicação na plataforma", () => {
  it("mostra o que é preciso para conferir: estabelecimento, telefone, conta, ramo e mensagem", async () => {
    montar();
    const item = await screen.findByRole("listitem", { name: "Barbearia Exemplo" });
    for (const texto of [
      "+5561900000000",
      "pessoa@exemplo.invalid",
      "Sou a dona desde 2020.",
      /Barbearia/,
    ])
      expect(within(item).getAllByText(texto, { exact: false }).length).toBeGreaterThan(0);
  });

  it("aprovar exige dizer como conferiu; só então chama o servidor", async () => {
    montar();
    const item = await screen.findByRole("listitem", { name: "Barbearia Exemplo" });
    const aprovar = within(item).getByRole("button", { name: "Aprovar" });
    expect(aprovar).toHaveProperty("disabled", true);
    fireEvent.change(within(item).getByLabelText("Como você conferiu"), {
      target: { value: "telefone_do_estabelecimento" },
    });
    fireEvent.change(within(item).getByLabelText("Anotação da conferência ou motivo"), {
      target: { value: "  liguei e confirmei  " },
    });
    fireEvent.click(aprovar);
    await waitFor(() =>
      expect(servidor.decidir).toHaveBeenCalledWith({
        data: {
          pedidoId: pedido.id,
          decisao: "aprovar",
          metodo: "telefone_do_estabelecimento",
          motivo: "liguei e confirmei",
        },
      }),
    );
    expect(await screen.findByText(/passou a ser de quem pediu/)).toBeTruthy();
  });

  it("recusar pede só o motivo", async () => {
    servidor.decidir.mockResolvedValue({ resultado: "recusado" });
    montar();
    const item = await screen.findByRole("listitem", { name: "Barbearia Exemplo" });
    const recusar = within(item).getByRole("button", { name: "Recusar" });
    expect(recusar).toHaveProperty("disabled", true);
    fireEvent.change(within(item).getByLabelText("Anotação da conferência ou motivo"), {
      target: { value: "não é do estabelecimento" },
    });
    fireEvent.click(recusar);
    await waitFor(() => expect(servidor.decidir).toHaveBeenCalled());
    expect(servidor.decidir.mock.calls[0][0].data.decisao).toBe("recusar");
  });

  it("e-mail sem confirmação: avisa e não deixa aprovar", async () => {
    servidor.listar.mockResolvedValue([{ ...pedido, email_confirmado: false }]);
    montar();
    const item = await screen.findByRole("listitem", { name: "Barbearia Exemplo" });
    fireEvent.change(within(item).getByLabelText("Como você conferiu"), {
      target: { value: "documento" },
    });
    fireEvent.change(within(item).getByLabelText("Anotação da conferência ou motivo"), {
      target: { value: "vi o documento" },
    });
    expect(within(item).getByRole("button", { name: "Aprovar" })).toHaveProperty("disabled", true);
    expect(within(item).getByText(/e-mail não confirmado/i)).toBeTruthy();
  });

  it("recusa do banco: diz o que aconteceu, em português", async () => {
    servidor.decidir.mockResolvedValue({ resultado: "ja_reivindicado" });
    montar();
    const item = await screen.findByRole("listitem", { name: "Barbearia Exemplo" });
    fireEvent.change(within(item).getByLabelText("Como você conferiu"), {
      target: { value: "visita" },
    });
    fireEvent.change(within(item).getByLabelText("Anotação da conferência ou motivo"), {
      target: { value: "fui lá" },
    });
    fireEvent.click(within(item).getByRole("button", { name: "Aprovar" }));
    expect(await screen.findByText(/já tem dono/)).toBeTruthy();
  });

  it("sem pedidos, diz; com falha, avisa e deixa tentar de novo", async () => {
    servidor.listar.mockResolvedValue([]);
    const vazio = montar();
    expect(await screen.findByText("Nenhum pedido esperando conferência.")).toBeTruthy();
    vazio.unmount();
    servidor.listar.mockRejectedValue(new Error("x"));
    montar();
    expect(await screen.findByRole("button", { name: /Tentar de novo/ })).toBeTruthy();
  });
});
