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

const cheia = {
  politica: {
    janelaGratuitaHoras: 24,
    janelaParcialHoras: 6,
    percentualParcial: 30,
    percentualFalta: 50,
  },
};

beforeEach(() => {
  leitura.fn.mockReset();
});
afterEach(cleanup);

describe("PoliticaDaLoja", () => {
  it("política cheia no passo de dados: título e os números da loja", async () => {
    leitura.fn.mockResolvedValue(cheia);
    render(<PoliticaDaLoja slug="loja-x" variante="etapa" />);
    const bloco = await screen.findByRole("region", { name: "Cancelamento e faltas" });
    expect(bloco.textContent).toContain("Cancele até 24 h antes do horário sem custo.");
    expect(bloco.textContent).toContain("30% do valor do serviço");
    expect(bloco.textContent).toContain("faltar sem avisar, a loja cobra 50%");
    expect(leitura.fn).toHaveBeenCalledWith({ data: { slug: "loja-x" } });
  });

  it("na página da loja vira uma seção com título de nível 2", async () => {
    leitura.fn.mockResolvedValue(cheia);
    render(<PoliticaDaLoja slug="loja-x" variante="secao" />);
    expect(
      await screen.findByRole("heading", { level: 2, name: /cancelamento e faltas/i }),
    ).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("carregando: nada na tela", () => {
    leitura.fn.mockReturnValue(new Promise(() => {}));
    const { container } = render(<PoliticaDaLoja slug="loja-x" variante="etapa" />);
    expect(container.textContent).toBe("");
  });

  it("loja sem política ou desligada: nada, nem aviso de erro", async () => {
    leitura.fn.mockResolvedValue({ politica: null });
    const { container } = render(<PoliticaDaLoja slug="loja-x" variante="etapa" />);
    await waitFor(() => expect(leitura.fn).toHaveBeenCalled());
    await Promise.resolve();
    expect(container.textContent).toBe("");
  });

  it("política sem nenhuma cobrança: nada a mostrar", async () => {
    leitura.fn.mockResolvedValue({
      politica: { ...cheia.politica, percentualParcial: 0, percentualFalta: 0 },
    });
    const { container } = render(<PoliticaDaLoja slug="loja-x" variante="etapa" />);
    await waitFor(() => expect(leitura.fn).toHaveBeenCalled());
    await Promise.resolve();
    expect(container.textContent).toBe("");
  });

  it("erro ou sem rede no passo de dados: avisa que não deu para ver, sem inventar política", async () => {
    leitura.fn.mockImplementation(() => Promise.reject(new Error("rede")));
    render(<PoliticaDaLoja slug="loja-x" variante="etapa" />);
    const aviso = await screen.findByTestId("politica-erro");
    expect(aviso.textContent).toBe(
      "Não foi possível ver a política de cancelamento agora. Se tiver dúvida, fale com a loja.",
    );
    expect(screen.queryByTestId("politica-da-loja")).toBeNull();
  });

  it("erro na página da loja: nada, a vitrine não mostra tropeço", async () => {
    leitura.fn.mockImplementation(() => Promise.reject(new Error("rede")));
    const { container } = render(<PoliticaDaLoja slug="loja-x" variante="secao" />);
    await waitFor(() => expect(leitura.fn).toHaveBeenCalled());
    await Promise.resolve();
    expect(container.textContent).toBe("");
  });

  it("trocar de loja lê de novo e descarta a resposta atrasada da anterior", async () => {
    let atrasada: (v: unknown) => void = () => {};
    leitura.fn
      .mockReturnValueOnce(new Promise((ok) => (atrasada = ok)))
      .mockResolvedValueOnce({ politica: null });
    const { rerender, container } = render(<PoliticaDaLoja slug="a" variante="etapa" />);
    rerender(<PoliticaDaLoja slug="b" variante="etapa" />);
    atrasada(cheia);
    await waitFor(() => expect(leitura.fn).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(container.textContent).toBe("");
  });

  it("trocou de loja: a política da anterior some já na troca, sem esperar a leitura da nova", async () => {
    leitura.fn.mockResolvedValueOnce(cheia).mockReturnValueOnce(new Promise(() => {}));
    const { rerender, container } = render(<PoliticaDaLoja slug="a" variante="etapa" />);
    await screen.findByTestId("politica-da-loja");
    rerender(<PoliticaDaLoja slug="b" variante="etapa" />);
    expect(container.textContent).toBe("");
    expect(leitura.fn).toHaveBeenLastCalledWith({ data: { slug: "b" } });
  });
});
