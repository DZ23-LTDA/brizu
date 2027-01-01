import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * G4 (fechamento, fatia 2): a lista de remoções do /platform separa os pedidos
 * que esperam a equipe dos resolvidos e carrega mais por cursor, sem teto fixo.
 */
const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  listar: vi.fn(),
  resolver: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/marketplace/remocao.functions", () => ({
  platformListarPedidosDeRemocao: (a: unknown) => mocks.listar(a),
  platformResolverPedidoDeRemocao: (a: unknown) => mocks.resolver(a),
}));

await import("@/routes/_authenticated/platform.remocoes-do-catalogo");

const pedido = (n: number, status = "removido_da_vitrine") => ({
  id: `id-${n}`,
  slug: `loja-${n}`,
  cidade: "Águas Lindas de Goiás",
  uf: "GO",
  status,
  created_at: "2026-12-09T10:00:00Z",
  resolvido_em: status === "removido_da_vitrine" ? null : "2026-12-10T10:00:00Z",
  tem_contato: false,
});

function montar() {
  const Tela = mocks.componente!;
  return render(<Tela />);
}

beforeEach(() => {
  mocks.listar.mockReset();
  mocks.resolver.mockReset();
});

describe("lista de remoções do /platform", () => {
  it("abre nos pedidos que esperam a equipe e troca para os resolvidos", async () => {
    mocks.listar.mockImplementation(async ({ data }: { data: { filtro: string } }) => ({
      pedidos: data.filtro === "abertos" ? [pedido(1)] : [pedido(2, "mantido_fora")],
      proxima: null,
    }));
    montar();
    expect(await screen.findByText("loja-1")).toBeTruthy();
    expect(mocks.listar).toHaveBeenLastCalledWith({ data: { filtro: "abertos", depoisDe: null } });
    expect(
      screen.getByRole("button", { name: "Aguardando a equipe" }).getAttribute("aria-pressed"),
    ).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Resolvidos" }));
    expect(await screen.findByText("loja-2")).toBeTruthy();
    expect(screen.queryByText("loja-1")).toBeNull();
    expect(mocks.listar).toHaveBeenLastCalledWith({
      data: { filtro: "resolvidos", depoisDe: null },
    });
  });

  it("carregar mais envia o cursor e junta a página seguinte", async () => {
    const cursor = { criadoEm: "2026-12-09T10:00:00Z", id: "id-1" };
    mocks.listar
      .mockResolvedValueOnce({ pedidos: [pedido(1)], proxima: cursor })
      .mockResolvedValueOnce({ pedidos: [pedido(2)], proxima: null });
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Carregar mais" }));
    expect(await screen.findByText("loja-2")).toBeTruthy();
    expect(screen.getByText("loja-1")).toBeTruthy();
    expect(mocks.listar).toHaveBeenLastCalledWith({
      data: { filtro: "abertos", depoisDe: cursor },
    });
    expect(screen.getByText("Fim da lista.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Carregar mais" })).toBeNull();
  });

  it("pedido resolvido sai da fila sem recarregar a lista", async () => {
    mocks.listar.mockResolvedValue({ pedidos: [pedido(1), pedido(2)], proxima: null });
    mocks.resolver.mockResolvedValue({ status: "mantido_fora" });
    montar();
    await screen.findByText("loja-1");
    fireEvent.click(screen.getAllByRole("button", { name: "Manter fora" })[0]!);
    await waitFor(() => expect(screen.queryByText("loja-1")).toBeNull());
    expect(screen.getByText("loja-2")).toBeTruthy();
    expect(mocks.listar).toHaveBeenCalledTimes(1);
  });

  it("decisão em andamento trava as abas: a resposta não cai na aba errada", async () => {
    mocks.listar.mockResolvedValue({ pedidos: [pedido(1)], proxima: null });
    let terminar: (v: unknown) => void = () => {};
    mocks.resolver.mockReturnValue(new Promise((r) => (terminar = r)));
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Manter fora" }));
    const resolvidos = screen.getByRole("button", { name: "Resolvidos" });
    expect(resolvidos.hasAttribute("disabled")).toBe(true);
    fireEvent.click(resolvidos);
    expect(mocks.listar).toHaveBeenCalledTimes(1);
    terminar({ status: "mantido_fora" });
    await waitFor(() => expect(screen.queryByText("loja-1")).toBeNull());
    expect(screen.getByRole("button", { name: "Resolvidos" }).hasAttribute("disabled")).toBe(false);
  });

  it("carregando mais, as decisões esperam; decidindo, o carregar mais espera", async () => {
    let entregar: (v: unknown) => void = () => {};
    mocks.listar
      .mockResolvedValueOnce({
        pedidos: [pedido(1)],
        proxima: { criadoEm: "2026-12-09T10:00:00Z", id: "id-1" },
      })
      .mockReturnValueOnce(new Promise((r) => (entregar = r)));
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Carregar mais" }));
    expect(screen.getByRole("button", { name: "Manter fora" }).hasAttribute("disabled")).toBe(true);
    entregar({ pedidos: [pedido(2)], proxima: null });
    await screen.findByText("loja-2");
    expect(
      screen.getAllByRole("button", { name: "Manter fora" })[0]!.hasAttribute("disabled"),
    ).toBe(false);
  });

  it("fila esvaziada com mais páginas ainda oferece carregar mais", async () => {
    mocks.listar.mockResolvedValue({
      pedidos: [pedido(1)],
      proxima: { criadoEm: "2026-12-09T10:00:00Z", id: "id-1" },
    });
    mocks.resolver.mockResolvedValue({ status: "mantido_fora" });
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Manter fora" }));
    await waitFor(() => expect(screen.queryByText("loja-1")).toBeNull());
    expect(screen.queryByText("Nenhum pedido aguardando a equipe.")).toBeNull();
    expect(screen.getByRole("button", { name: "Carregar mais" })).toBeTruthy();
  });

  it("filas vazias têm mensagem própria; erro de leitura não vira fila vazia", async () => {
    mocks.listar.mockResolvedValueOnce({ pedidos: [], proxima: null });
    const { unmount } = montar();
    expect(await screen.findByText("Nenhum pedido aguardando a equipe.")).toBeTruthy();
    unmount();

    mocks.listar.mockRejectedValueOnce(new Error("sem rede"));
    montar();
    expect((await screen.findByRole("alert")).textContent).toContain("sem rede");
    expect(screen.queryByText("Nenhum pedido aguardando a equipe.")).toBeNull();
  });

  it("falha ao carregar mais mantém o que já estava na tela", async () => {
    mocks.listar
      .mockResolvedValueOnce({
        pedidos: [pedido(1)],
        proxima: { criadoEm: "2026-12-09T10:00:00Z", id: "id-1" },
      })
      .mockRejectedValueOnce(new Error("Não foi possível carregar os pedidos de remoção."));
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Carregar mais" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível");
    expect(screen.getByText("loja-1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Carregar mais" })).toBeTruthy();
  });
});
