// /app/pacotes (migração 20261124002720): o pacote do cliente aparece com
// serviço, loja, saldo e validade; erro de leitura não vira "nenhum pacote".
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode, type ComponentType, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listar: vi.fn<() => Promise<unknown>>(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: unknown) => ({ options: opcoes }),
  Link: ({
    to,
    params,
    children,
  }: {
    to: string;
    params: { slug: string };
    children: ReactNode;
  }) => <a href={to.replace("$slug", params.slug)}>{children}</a>,
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: () => Promise<unknown>) => fn,
}));
vi.mock("@/lib/financeiro/packages.functions", () => ({
  listMyPackages: () => mocks.listar(),
}));

vi.mock("@/components/clube/meus-clubes", () => ({ MeusClubes: () => null }));

const modulo = await import("@/routes/_authenticated/app/pacotes");
const Pagina = (modulo.Route as unknown as { options: { component: ComponentType } }).options
  .component;

const PACOTE = {
  id: "p1",
  status: "active",
  total_sessoes: 4,
  sessoes_usadas: 1,
  comprado_em: "2026-12-14T12:00:00Z",
  // 23:30 de 12/01 em Manaus
  vence_em: "2099-01-13T03:30:00Z",
  pacote: "Pacote 4 cortes",
  descricao: null,
  servicos: ["Barba", "Corte"],
  loja: "Studio Prova",
  loja_slug: "prova",
  loja_fuso: "America/Manaus",
  devolvido_cents: 0,
  cancelado_em: null as string | null,
};

afterEach(() => {
  cleanup();
  mocks.listar.mockReset();
});

describe("/app/pacotes", () => {
  it("mostra o pacote do cliente: nome, serviços, loja, saldo e validade", async () => {
    mocks.listar.mockResolvedValue([PACOTE]);
    render(<Pagina />);
    expect(await screen.findByText("Pacote 4 cortes")).toBeTruthy();
    expect(screen.getByText("Studio Prova")).toBeTruthy();
    expect(screen.getByText("Barba, Corte")).toBeTruthy();
    expect(screen.getByText("3 sessões restantes")).toBeTruthy();
    expect(screen.getByText("Ativo")).toBeTruthy();
    expect(screen.getByText("Vence em 12/01/2099")).toBeTruthy();
  });

  it("cancelado com devolução: diz quanto voltou, e não promete sessão", async () => {
    mocks.listar.mockResolvedValue([{ ...PACOTE, status: "canceled", devolvido_cents: 7000 }]);
    render(<Pagina />);
    expect((await screen.findByText(/com devolução de/)).textContent).toMatch(/R\$\s70,00/);
    expect(screen.queryByText(/sessões restantes/)).toBeNull();
  });

  it("cancelado sem devolução: diz o dia no estabelecimento, e não fala em valor", async () => {
    mocks.listar.mockResolvedValue([
      // 23:30 de 28/12 em Manaus
      { ...PACOTE, status: "canceled", cancelado_em: "2026-12-29T03:30:00Z" },
    ]);
    render(<Pagina />);
    expect(await screen.findByText("Cancelado em 28/12/2026")).toBeTruthy();
    expect(screen.queryByText(/[Dd]evolução/)).toBeNull();
    // sabe que acabou e com quem falar; a validade não importa mais
    expect(screen.getByText(/Este pacote não está mais ativo\. Dúvidas\? Fale com/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Studio Prova" })).toHaveAttribute("href", "/prova");
    expect(screen.queryByText(/Vence em/)).toBeNull();
  });

  it("o cancelado antes de a data ser guardada também diz com quem falar; o ativo não", async () => {
    mocks.listar.mockResolvedValue([{ ...PACOTE, status: "canceled" }]);
    const { unmount } = render(<Pagina />);
    expect(await screen.findByRole("link", { name: "Studio Prova" })).toBeTruthy();
    unmount();
    mocks.listar.mockResolvedValue([PACOTE]);
    render(<Pagina />);
    await screen.findByText("Ativo");
    expect(screen.queryByRole("link", { name: "Studio Prova" })).toBeNull();
  });

  it("ativo com a validade passada aparece como Vencido", async () => {
    mocks.listar.mockResolvedValue([{ ...PACOTE, vence_em: "2020-01-01T12:00:00Z" }]);
    render(<Pagina />);
    expect(await screen.findByText("Vencido")).toBeTruthy();
    expect(screen.getByText(/Venceu em/)).toBeTruthy();
  });

  it("esgotado com a validade passada: mantém Esgotado e diz Venceu em", async () => {
    mocks.listar.mockResolvedValue([
      { ...PACOTE, status: "depleted", sessoes_usadas: 4, vence_em: "2020-01-01T12:00:00Z" },
    ]);
    render(<Pagina />);
    expect(await screen.findByText("Esgotado")).toBeTruthy();
    expect(screen.getByText(/Venceu em/)).toBeTruthy();
  });

  it("resposta fora de ordem: a chamada antiga que chega depois não sobrescreve a nova", async () => {
    // StrictMode roda o efeito duas vezes: a 1ª chamada (lenta) chega por último
    let soltarAntiga: (v: unknown) => void = () => {};
    mocks.listar
      .mockImplementationOnce(() => new Promise((ok) => (soltarAntiga = ok)))
      .mockResolvedValueOnce([PACOTE]);
    render(
      <StrictMode>
        <Pagina />
      </StrictMode>,
    );
    expect(await screen.findByText("Pacote 4 cortes")).toBeTruthy();
    soltarAntiga([{ ...PACOTE, id: "velho", pacote: "Pacote antigo" }]);
    await new Promise((ok) => setTimeout(ok, 20));
    expect(screen.queryByText("Pacote antigo")).toBeNull();
    expect(screen.getByText("Pacote 4 cortes")).toBeTruthy();
  });

  it("sem pacote: a frase de vazio", async () => {
    mocks.listar.mockResolvedValue([]);
    render(<Pagina />);
    // o carregamento também é role="status": espera a frase, depois confere o papel
    const vazio = await screen.findByText("Você ainda não tem pacotes.");
    expect(vazio.getAttribute("role")).toBe("status");
  });

  it("falha na leitura: aviso com Tentar de novo, nunca 'nenhum pacote'; tentar de novo carrega", async () => {
    mocks.listar.mockRejectedValueOnce(new Error("x")).mockResolvedValueOnce([PACOTE]);
    render(<Pagina />);
    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toContain("Não foi possível carregar seus pacotes agora.");
    expect(screen.queryByText(/não tem pacotes/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Pacote 4 cortes")).toBeTruthy();
    expect(mocks.listar).toHaveBeenCalledTimes(2);
  });
});
