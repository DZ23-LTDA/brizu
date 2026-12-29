import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Vender produto do estoque na comanda (20261124003485): escolher, avisar do estoque sem travar, e a lista da gestão.
const banco = vi.hoisted(() => ({
  chamadas: [] as Array<[string, Record<string, unknown>]>,
  respostas: {} as Record<string, unknown>,
  erros: {} as Record<string, { message: string } | undefined>,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: Record<string, unknown>) => {
      banco.chamadas.push([nome, args]);
      return Promise.resolve({
        data: banco.respostas[nome] ?? null,
        error: banco.erros[nome] ?? null,
      });
    },
  },
}));
const aviso = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: aviso } }));

import { AdicionarProduto } from "@/components/comandas/adicionar-produto";
import { VendasSemEstoque } from "@/components/estoque/vendas-sem-estoque";
import { faltaNoEstoque, type ProdutoAVenda } from "@/lib/loja/venda-de-produto";

const produto = (id: string, name: string, stock_qty: number): ProdutoAVenda => ({
  id,
  name,
  price_cents: 3000,
  stock_qty,
  unit: "un",
});
const OLEO = produto("p1", "Óleo para barba", 2);
const POMADA = produto("p2", "Pomada", 10);

afterEach(() => {
  cleanup();
  aviso.mockReset();
  Object.assign(banco, { chamadas: [], respostas: {}, erros: {} });
});

const buscar = (texto: string) =>
  fireEvent.change(screen.getByLabelText("Buscar produto do estoque"), {
    target: { value: texto },
  });

describe("adicionar produto do estoque", () => {
  it("acha sem acento, mostra preço e estoque, e manda quantidade e preço cobrado", async () => {
    const onAdicionar = vi.fn().mockResolvedValue(true);
    render(<AdicionarProduto produtos={[OLEO, POMADA]} onAdicionar={onAdicionar} />);
    expect(screen.queryByRole("button")).toBeNull();
    buscar("oleo");
    fireEvent.click(screen.getByRole("button", { name: /Óleo para barba.*30,00, 2 un/ }));
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("Preço de cada um (R$)"), {
      target: { value: "25,50" },
    });
    expect(screen.queryByText(/a gestão recebe a diferença/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
    await waitFor(() => expect(screen.getByLabelText("Buscar produto do estoque")).toBeTruthy());
    expect(onAdicionar).toHaveBeenCalledWith({ produto: OLEO, precoCents: 2550, quantos: 2 });
  });

  it("acima do estoque avisa e deixa vender", async () => {
    const onAdicionar = vi.fn().mockResolvedValue(true);
    render(<AdicionarProduto produtos={[OLEO]} onAdicionar={onAdicionar} />);
    buscar("óleo");
    fireEvent.click(screen.getByRole("button", { name: /Óleo/ }));
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "3" } });
    expect(screen.getByText(/No estoque: 2 un.*a gestão recebe a diferença/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
    await waitFor(() => expect(onAdicionar).toHaveBeenCalledTimes(1));
  });

  it.each([
    ["Quantidade", "0", /vai de 1 a 999/],
    ["Quantidade", "1,5", /vai de 1 a 999/],
    ["Preço de cada um (R$)", "", /maior que zero/],
    ["Preço de cada um (R$)", "1,234", /1\.234,56/],
  ])("%s %j não entra na comanda", async (campo, valor, texto) => {
    const onAdicionar = vi.fn();
    render(<AdicionarProduto produtos={[OLEO]} onAdicionar={onAdicionar} />);
    buscar("oleo");
    fireEvent.click(screen.getByRole("button", { name: /Óleo/ }));
    fireEvent.change(screen.getByLabelText(campo), { target: { value: valor } });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(texto);
    expect(onAdicionar).not.toHaveBeenCalled();
  });

  it("se o banco recusa, a escolha continua na tela", async () => {
    render(<AdicionarProduto produtos={[OLEO]} onAdicionar={vi.fn().mockResolvedValue(false)} />);
    buscar("oleo");
    fireEvent.click(screen.getByRole("button", { name: /Óleo/ }));
    const botao = screen.getByRole("button", { name: "Adicionar" }) as HTMLButtonElement;
    fireEvent.click(botao);
    await waitFor(() => expect(botao.disabled).toBe(false));
    expect(screen.getByText("Óleo para barba")).toBeTruthy();
  });

  it("sem resultado, diz que não há", () => {
    render(<AdicionarProduto produtos={[OLEO]} onAdicionar={vi.fn()} />);
    buscar("shampoo");
    expect(screen.getByText("Nenhum produto à venda com esse nome.")).toBeTruthy();
  });
});

it("o mesmo produto em dois itens soma na conta do estoque; avulso não entra", () => {
  const itens = [
    { product_id: "p1", quantity: 2 },
    { product_id: "p1", quantity: 1 },
    { product_id: "p2", quantity: 10 },
    { product_id: null, quantity: 99 },
  ];
  expect([...faltaNoEstoque(itens, [OLEO, POMADA]).keys()]).toEqual(["p1"]);
});

describe("vendido além do estoque, para a gestão", () => {
  const LER = "brizu_vendas_sem_estoque";
  const CONFERIR = "brizu_conferir_venda_sem_estoque";
  const venda = {
    id: 7,
    comanda_id: "abcdef12-0000-4000-8000-000000000000",
    produto: "Pomada",
    unidade: "un",
    vendido: 3,
    baixado: 1,
    em: "2027-06-27T02:00:00Z",
  };
  const montar = () =>
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <VendasSemEstoque shopId="loja" fuso="America/Sao_Paulo" />
      </QueryClientProvider>,
    );

  it("mostra a diferença no relógio do estabelecimento, e conferir tira da lista", async () => {
    banco.respostas = { [LER]: { total: 60, vendas: [venda] } };
    montar();
    expect(
      await screen.findByText(
        "26/06/2027 às 23:00, comanda #abcdef12. Vendido: 3 un. No estoque havia 1 un.",
      ),
    ).toBeTruthy();
    expect(screen.getByText(/Mais 59/)).toBeTruthy();
    banco.respostas = { [LER]: { total: 0, vendas: [] } };
    fireEvent.click(screen.getByRole("button", { name: /Marcar como conferida.*Pomada/ }));
    await waitFor(() => expect(screen.queryByText("Vendido além do estoque")).toBeNull());
    expect(banco.chamadas).toContainEqual([CONFERIR, { _id: 7 }]);
  });

  it("se conferir falha, avisa e a venda continua na lista", async () => {
    banco.respostas = { [LER]: { total: 1, vendas: [venda] } };
    banco.erros = { [CONFERIR]: { message: "x" } };
    montar();
    fireEvent.click(await screen.findByRole("button", { name: /Pomada/ }));
    await waitFor(() => expect(aviso).toHaveBeenCalled());
    expect(screen.getByText("Pomada")).toBeTruthy();
  });

  it("se a leitura falha, oferece tentar de novo", async () => {
    banco.erros = { [LER]: { message: "x" } };
    montar();
    expect(await screen.findByText(/Não foi possível ver as vendas/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Tentar/ })).toBeTruthy();
  });
});
