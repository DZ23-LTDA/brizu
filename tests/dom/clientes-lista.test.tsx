import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  shop: { id: "loja-a", timezone: "America/Sao_Paulo" } as { id: string } | null,
  lerPagina: vi.fn(),
  contarClientes: vi.fn(),
  contarPorSegmento: vi.fn(),
  fidelidadeEmUso: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({ options: opcoes }),
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.shop, loading: false }),
}));
vi.mock("@/hooks/use-contexts", () => ({ useUserContexts: () => ({ contexts: [] }) }));
vi.mock("@/components/admin/new-client-dialog", () => ({ NewClientDialog: () => null }));
vi.mock("@/components/admin/client-groups-dialog", () => ({ ClientGroupsDialog: () => null }));
vi.mock("@/lib/clientes/clientes-da-loja", async (original) => ({
  ...(await original<typeof import("@/lib/clientes/clientes-da-loja")>()),
  lerPaginaDeClientes: mocks.lerPagina,
  contarClientes: mocks.contarClientes,
  contarPorSegmento: mocks.contarPorSegmento,
  fidelidadeEmUso: mocks.fidelidadeEmUso,
}));

const { Route } = await import("@/routes/_authenticated/admin/clientes");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

function ficha(id: string, nome: string) {
  return {
    id,
    name: nome,
    phone: "61999990000",
    email: null,
    loyalty_points: 0,
    cashback_balance: 0,
    total_no_shows: 0,
    created_at: "2026-01-01T00:00:00Z",
  };
}
function pagina(ids: string[], proximo: unknown = null, loja = "A") {
  return {
    fichas: ids.map((id) => ficha(id, `Cliente ${loja} ${id}`)),
    indicadores: [],
    proximo,
  };
}

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const r = render(
    <QueryClientProvider client={qc}>
      <Pagina />
    </QueryClientProvider>,
  );
  return { ...r, qc };
}

beforeEach(() => {
  mocks.shop = { id: "loja-a" };
  mocks.lerPagina.mockReset();
  mocks.contarClientes.mockReset().mockResolvedValue(3);
  mocks.fidelidadeEmUso.mockReset().mockResolvedValue(true);
  mocks.contarPorSegmento
    .mockReset()
    .mockResolvedValue({ vip: 1500, frequente: 0, novo: 0, em_risco: 0, dormente: 0, ativo: 0 });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("PH-09: pontos e cashback só com o programa em uso", () => {
  it("programa em uso: a coluna e o item do cartão aparecem", async () => {
    mocks.lerPagina.mockResolvedValue(pagina(["1"]));
    montar();
    expect(await screen.findByRole("columnheader", { name: "Pontos/cashback" })).toBeTruthy();
    expect(screen.getAllByText("Pontos/cashback").length).toBe(2);
    expect(mocks.fidelidadeEmUso).toHaveBeenCalledWith("loja-a");
  });

  it("programa sem uso: a coluna e o item do cartão somem", async () => {
    mocks.fidelidadeEmUso.mockResolvedValue(false);
    mocks.lerPagina.mockResolvedValue(pagina(["1"]));
    montar();
    expect((await screen.findAllByText("Cliente A 1")).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByText("Pontos/cashback")).toBeNull());
    expect(screen.queryByText("0 pts")).toBeNull();
    expect(screen.queryByText(/0 pts, /)).toBeNull();
  });

  it("sem resposta sobre o programa (erro), a coluna fica, como antes", async () => {
    mocks.fidelidadeEmUso.mockRejectedValue(new Error("falhou"));
    mocks.lerPagina.mockResolvedValue(pagina(["1"]));
    montar();
    expect(await screen.findByRole("columnheader", { name: "Pontos/cashback" })).toBeTruthy();
  });
});

describe("F24: tela de Clientes", () => {
  it("no celular o cartão não passa da tela e os controles têm alvo de toque", async () => {
    const comEmail = ficha("1", "Cliente A 1");
    mocks.lerPagina.mockResolvedValue({
      fichas: [{ ...comEmail, email: "um.endereco.muito.comprido@dominio.example.com" }],
      indicadores: [],
      proximo: null,
    });
    const { container } = montar();
    const chip = await screen.findByRole("button", { name: "VIP (1500)" });

    // sem a coluna de mínimo zero, o e-mail alargava todos os cartões
    expect(container.querySelector("ul")).toHaveClass("grid-cols-1");
    const email = within(container.querySelector("ul")!).getByText(/comprido@/);
    expect(email).toHaveClass("[overflow-wrap:anywhere]");
    expect(email).not.toHaveClass("truncate");
    expect(chip).toHaveClass("any-pointer-coarse:min-h-11");
    expect(container.querySelector("summary")).toHaveClass("any-pointer-coarse:py-3");
  });

  it("carregando mostra status, depois a lista e o total exato", async () => {
    mocks.lerPagina.mockResolvedValue(pagina(["1", "2", "3"]));
    montar();
    expect(screen.getByRole("status", { name: /carregando clientes/i })).toBeTruthy();
    expect(screen.getAllByTestId("esqueleto-de-cliente")).toHaveLength(5);
    expect((await screen.findAllByText("Cliente A 1")).length).toBeGreaterThan(0);
    expect(await screen.findByText("Mostrando 3 de 3 clientes.")).toBeTruthy();
  });

  it("o chip do segmento mostra a contagem do servidor (acima de 1000)", async () => {
    mocks.lerPagina.mockResolvedValue(pagina(["1"]));
    montar();
    expect(await screen.findByRole("button", { name: "VIP (1500)" })).toBeTruthy();
  });

  it("'Carregar mais' traz a próxima página e mostra quantos faltam", async () => {
    mocks.contarClientes.mockResolvedValue(4);
    mocks.lerPagina
      .mockResolvedValueOnce(pagina(["1", "2"], { tipo: "ficha", created_at: "x", id: "2" }))
      .mockResolvedValueOnce(pagina(["3", "4"]));
    montar();
    const mais = await screen.findByRole("button", { name: "Carregar mais (faltam 2)" });
    fireEvent.click(mais);
    expect((await screen.findAllByText("Cliente A 4")).length).toBeGreaterThan(0);
    expect(mocks.lerPagina).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: { tipo: "ficha", created_at: "x", id: "2" } }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /carregar mais/i })).toBeNull(),
    );
  });

  it("a busca vai ao servidor 300 ms depois da última tecla, e só com 2+ caracteres", async () => {
    mocks.lerPagina.mockResolvedValue(pagina(["1"]));
    montar();
    await screen.findAllByText("Cliente A 1");
    vi.useFakeTimers();
    const campo = screen.getByRole("textbox", { name: /buscar cliente/i });
    fireEvent.change(campo, { target: { value: "a" } });
    act(() => vi.advanceTimersByTime(400));
    fireEvent.change(campo, { target: { value: "an" } });
    act(() => vi.advanceTimersByTime(200));
    fireEvent.change(campo, { target: { value: "ana" } });
    act(() => vi.advanceTimersByTime(299));
    expect(mocks.lerPagina.mock.calls.every((c) => c[0].busca === "")).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    vi.useRealTimers();
    await waitFor(() =>
      expect(mocks.lerPagina).toHaveBeenLastCalledWith(expect.objectContaining({ busca: "ana" })),
    );
    // "a" e "an" nunca foram ao servidor
    expect(mocks.lerPagina.mock.calls.some((c) => c[0].busca === "a")).toBe(false);
    expect(mocks.lerPagina.mock.calls.some((c) => c[0].busca === "an")).toBe(false);
  });

  it("cliente que aparece em duas páginas (a visão mudou) é mostrado uma vez só", async () => {
    mocks.contarClientes.mockResolvedValue(3);
    mocks.lerPagina
      .mockResolvedValueOnce(pagina(["1", "2"], { tipo: "ficha", created_at: "x", id: "2" }))
      .mockResolvedValueOnce(pagina(["2", "3"]));
    montar();
    fireEvent.click(await screen.findByRole("button", { name: /carregar mais/i }));
    expect((await screen.findAllByText("Cliente A 3")).length).toBeGreaterThan(0);
    // tabela e cartões: uma vez em cada, nunca duas
    expect(screen.getAllByText("Cliente A 2")).toHaveLength(2);
    expect(screen.getByText("Mostrando 3 de 3 clientes.")).toBeTruthy();
  });

  it("indicadores que falham: a lista fica e um aviso oferece tentar de novo", async () => {
    mocks.lerPagina
      .mockResolvedValueOnce({ ...pagina(["1"]), indicadoresFalharam: true })
      .mockResolvedValue(pagina(["1"]));
    montar();
    expect((await screen.findAllByText("Cliente A 1")).length).toBeGreaterThan(0);
    expect(screen.getByText(/não foi possível carregar os indicadores/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() =>
      expect(screen.queryByText(/não foi possível carregar os indicadores/i)).toBeNull(),
    );
  });

  it("um símbolo sozinho busca e não encontra nada (não mostra a lista inteira)", async () => {
    mocks.lerPagina.mockImplementation(async (a: { busca: string }) =>
      a.busca ? pagina([]) : pagina(["1"]),
    );
    montar();
    await screen.findAllByText("Cliente A 1");
    fireEvent.change(screen.getByRole("textbox", { name: /buscar cliente/i }), {
      target: { value: "%" },
    });
    expect(await screen.findByText('Nenhum cliente com "%".')).toBeTruthy();
  });

  it("com 1 caractere, avisa que a busca ainda não começou", async () => {
    mocks.lerPagina.mockResolvedValue(pagina(["1"]));
    montar();
    await screen.findAllByText("Cliente A 1");
    fireEvent.change(screen.getByRole("textbox", { name: /buscar cliente/i }), {
      target: { value: "z" },
    });
    expect(screen.getByText(/digite ao menos 2 letras ou números/i)).toBeTruthy();
  });

  it("busca sem resultado diz o termo buscado", async () => {
    mocks.lerPagina.mockImplementation(async (a: { busca: string }) =>
      a.busca ? pagina([]) : pagina(["1"]),
    );
    montar();
    await screen.findAllByText("Cliente A 1");
    fireEvent.change(screen.getByRole("textbox", { name: /buscar cliente/i }), {
      target: { value: "zzz" },
    });
    expect(await screen.findByText('Nenhum cliente com "zzz".')).toBeTruthy();
  });

  it("erro na lista: aviso com 'Tentar de novo' que lê de novo", async () => {
    mocks.lerPagina.mockRejectedValueOnce(new Error("falhou")).mockResolvedValue(pagina(["1"]));
    montar();
    expect(await screen.findByText("Não foi possível carregar os clientes.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect((await screen.findAllByText("Cliente A 1")).length).toBeGreaterThan(0);
  });

  it("loja sem clientes: o estado vazio", async () => {
    mocks.contarClientes.mockResolvedValue(0);
    mocks.lerPagina.mockResolvedValue(pagina([]));
    montar();
    expect(await screen.findByTestId("clientes-vazio")).toHaveTextContent(/nenhum cliente ainda/i);
  });

  it("troca de loja: a lista da anterior some e a nova é lida com a loja nova", async () => {
    mocks.lerPagina.mockImplementation(async (a: { shopId: string }) =>
      pagina(["1"], null, a.shopId === "loja-a" ? "A" : "B"),
    );
    const r = montar();
    await screen.findAllByText("Cliente A 1");
    mocks.shop = { id: "loja-b" };
    r.rerender(
      <QueryClientProvider client={r.qc}>
        <Pagina />
      </QueryClientProvider>,
    );
    expect(screen.queryAllByText("Cliente A 1")).toHaveLength(0);
    expect((await screen.findAllByText("Cliente B 1")).length).toBeGreaterThan(0);
    expect(mocks.lerPagina).toHaveBeenLastCalledWith(expect.objectContaining({ shopId: "loja-b" }));
  });
});
