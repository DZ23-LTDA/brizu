// @vitest-environment jsdom
// "Cancelamento e faltas" à vista antes de confirmar: estados e texto.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const leitura = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/lib/loja/politica-publica.functions", () => ({
  lerPoliticaPublica: (...a: unknown[]) => leitura.fn(...a),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const { PoliticaDaLoja } = await import("@/components/shop/politica-da-loja");
const { _limparPoliticasEmCache, adiantarPolitica } = await import("@/lib/loja/politica-em-cache");

const cheia = {
  politica: {
    janelaGratuitaHoras: 24,
    janelaParcialHoras: 6,
    percentualParcial: 30,
    percentualFalta: 50,
  },
  pedeSinal: false,
};
const vazia = { politica: null, pedeSinal: false };

beforeEach(() => {
  leitura.fn.mockReset();
  _limparPoliticasEmCache();
});
afterEach(cleanup);

describe("PoliticaDaLoja", () => {
  it("política cheia no passo de dados: título e os números do estabelecimento", async () => {
    leitura.fn.mockResolvedValue(cheia);
    render(<PoliticaDaLoja slug="loja-x" variante="etapa" />);
    const bloco = await screen.findByRole("region", { name: "Cancelamento e faltas" });
    expect(bloco.textContent).toContain("Cancele até 1 dia antes do horário sem custo.");
    expect(bloco.textContent).toContain("30% do valor do serviço");
    expect(bloco.textContent).toContain("faltar sem avisar, o estabelecimento cobra 50%");
    expect(leitura.fn).toHaveBeenCalledWith({ data: { slug: "loja-x" } });
  });

  it("com sinal: a frase neutra do sinal vem por último; sem sinal, não vem", async () => {
    leitura.fn.mockResolvedValue({ ...cheia, pedeSinal: true });
    render(<PoliticaDaLoja slug="loja-x" variante="etapa" />);
    const itens = (await screen.findAllByRole("listitem")).map((i) => i.textContent);
    expect(itens.at(-1)).toBe("Sobre o sinal pago, combine a devolução com o estabelecimento.");
    cleanup();
    _limparPoliticasEmCache();
    leitura.fn.mockResolvedValue(cheia);
    render(<PoliticaDaLoja slug="loja-x" variante="etapa" />);
    await screen.findByRole("region", { name: "Cancelamento e faltas" });
    expect(screen.queryByText(/sobre o sinal/i)).toBeNull();
  });

  it("só sinal, sem política de cancelamento: o bloco traz só a frase do sinal", async () => {
    leitura.fn.mockResolvedValue({ politica: null, pedeSinal: true });
    render(<PoliticaDaLoja slug="loja-x" variante="etapa" />);
    expect((await screen.findAllByRole("listitem")).map((i) => i.textContent)).toEqual([
      "Sobre o sinal pago, combine a devolução com o estabelecimento.",
    ]);
  });

  it("na página do estabelecimento vira uma seção com título de nível 2", async () => {
    leitura.fn.mockResolvedValue(cheia);
    render(<PoliticaDaLoja slug="loja-x" variante="secao" />);
    expect(
      await screen.findByRole("heading", { level: 2, name: /cancelamento e faltas/i }),
    ).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("carregando no passo de dados: a altura fica reservada (sem salto de layout)", () => {
    leitura.fn.mockReturnValue(new Promise(() => {}));
    const { container } = render(<PoliticaDaLoja slug="loja-x" variante="etapa" />);
    const reserva = screen.getByTestId("politica-reservada");
    expect(reserva.className).toContain("min-h-");
    expect(reserva.getAttribute("aria-hidden")).toBe("true");
    expect(container.textContent).toBe("");
  });

  it("carregando na página do estabelecimento: nada na tela", () => {
    leitura.fn.mockReturnValue(new Promise(() => {}));
    const { container } = render(<PoliticaDaLoja slug="loja-x" variante="secao" />);
    expect(container.innerHTML).toBe("");
  });

  it("já adiantada pelo agendar: o bloco entra pronto, sem reserva e sem nova leitura", async () => {
    leitura.fn.mockResolvedValue(cheia);
    await adiantarPolitica("loja-x", leitura.fn as never);
    leitura.fn.mockClear();
    render(<PoliticaDaLoja slug="loja-x" variante="etapa" />);
    expect(screen.getByRole("region", { name: "Cancelamento e faltas" })).toBeTruthy();
    expect(screen.queryByTestId("politica-reservada")).toBeNull();
    expect(leitura.fn).not.toHaveBeenCalled();
  });

  it("sem política (ou desligada) e sem sinal: nada, nem aviso de erro, e a reserva some", async () => {
    leitura.fn.mockResolvedValue(vazia);
    const { container } = render(<PoliticaDaLoja slug="loja-x" variante="etapa" />);
    await waitFor(() => expect(screen.queryByTestId("politica-reservada")).toBeNull());
    expect(container.textContent).toBe("");
  });

  it("política sem nenhuma cobrança: nada a mostrar", async () => {
    leitura.fn.mockResolvedValue({
      politica: { ...cheia.politica, percentualParcial: 0, percentualFalta: 0 },
      pedeSinal: false,
    });
    const { container } = render(<PoliticaDaLoja slug="loja-x" variante="etapa" />);
    await waitFor(() => expect(screen.queryByTestId("politica-reservada")).toBeNull());
    expect(container.textContent).toBe("");
  });

  it("erro ou sem rede no passo de dados: avisa que não deu para ver, sem inventar política", async () => {
    leitura.fn.mockImplementation(() => Promise.reject(new Error("rede")));
    render(<PoliticaDaLoja slug="loja-x" variante="etapa" />);
    const aviso = await screen.findByTestId("politica-erro");
    expect(aviso.textContent).toBe(
      "Não foi possível ver a política de cancelamento agora. Se tiver dúvida, fale com o estabelecimento.",
    );
    expect(screen.queryByTestId("politica-da-loja")).toBeNull();
    expect(screen.queryByTestId("politica-reservada")).toBeNull();
  });

  it("erro na página do estabelecimento: nada, a vitrine não mostra tropeço", async () => {
    leitura.fn.mockImplementation(() => Promise.reject(new Error("rede")));
    const { container } = render(<PoliticaDaLoja slug="loja-x" variante="secao" />);
    await waitFor(() => expect(leitura.fn).toHaveBeenCalled());
    await Promise.resolve();
    expect(container.textContent).toBe("");
  });

  it("trocar de estabelecimento lê de novo e descarta a resposta atrasada do anterior", async () => {
    let atrasada: (v: unknown) => void = () => {};
    leitura.fn
      .mockReturnValueOnce(new Promise((ok) => (atrasada = ok)))
      .mockResolvedValueOnce(vazia);
    const { rerender, container } = render(<PoliticaDaLoja slug="a" variante="etapa" />);
    rerender(<PoliticaDaLoja slug="b" variante="etapa" />);
    atrasada(cheia);
    await waitFor(() => expect(leitura.fn).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId("politica-reservada")).toBeNull());
    expect(container.textContent).toBe("");
  });

  it("trocou de estabelecimento: a política do anterior some já na troca", async () => {
    leitura.fn.mockResolvedValueOnce(cheia).mockReturnValueOnce(new Promise(() => {}));
    const { rerender, container } = render(<PoliticaDaLoja slug="a" variante="etapa" />);
    await screen.findByTestId("politica-da-loja");
    rerender(<PoliticaDaLoja slug="b" variante="etapa" />);
    expect(container.textContent).toBe("");
    // a leitura sai num microtarefa (erro síncrono vira rejeição): espera ela
    await waitFor(() => expect(leitura.fn).toHaveBeenLastCalledWith({ data: { slug: "b" } }));
  });
});
