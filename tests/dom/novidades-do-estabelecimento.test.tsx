/** Novidades na tela do cliente: nada quando não há, aviso quando a leitura falha, imagem que não quebra. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ ler: vi.fn() }));
vi.mock("@/lib/cliente/noticias-do-cliente", () => ({ noticiasDoCliente: m.ler }));

import { NovidadesDosEstabelecimentos } from "@/components/app/novidades-dos-estabelecimentos";

const noticia = {
  id: "n1",
  shopId: "loja-1",
  titulo: "Semana da hidratação",
  texto: "Preço especial de terça a quinta.",
  imagem: "https://armazenamento.invalid/foto.webp",
  loja: { nome: "Estúdio de Prova", slug: "estudio-de-prova" },
};

describe("novidades dos estabelecimentos", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it("mostra a notícia com o caminho para o estabelecimento, e a imagem que falha some", async () => {
    m.ler.mockResolvedValue([noticia]);
    const { container } = render(<NovidadesDosEstabelecimentos />);
    expect(await screen.findByRole("heading", { name: "Semana da hidratação" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Estúdio de Prova" }).getAttribute("href")).toBe(
      "/estudio-de-prova",
    );
    await waitFor(() => expect(container.querySelector("img")).not.toBeNull());
    expect(screen.getByRole("img", { name: "Imagem de: Semana da hidratação" })).toBeTruthy();
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
  });

  it("sem notícia não aparece nada", async () => {
    m.ler.mockResolvedValue([]);
    const { container } = render(<NovidadesDosEstabelecimentos />);
    await waitFor(() => expect(m.ler).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("falha avisa e deixa tentar de novo", async () => {
    m.ler.mockRejectedValueOnce(new Error("caiu")).mockResolvedValue([noticia]);
    render(<NovidadesDosEstabelecimentos />);
    fireEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByRole("heading", { name: "Semana da hidratação" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  });
});
