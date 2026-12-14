/** A troca de tela no painel é anunciada, e cada tela tem um nome. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { flatten, NAV, rotuloDaTela } from "@/components/admin-nav-items";
import { AnuncioDeTela } from "@/components/anuncio-de-tela";

afterEach(cleanup);

describe("anúncio de tela", () => {
  it("fica calado ao abrir e anuncia a tela nova na mesma região", () => {
    const { rerender } = render(<AnuncioDeTela tela="Hoje" />);
    const regiao = screen.getByRole("status");
    expect(regiao.textContent).toBe("");
    rerender(<AnuncioDeTela tela="Agenda" />);
    expect(screen.getByRole("status")).toBe(regiao);
    expect(regiao.textContent).toBe("Tela: Agenda");
  });
});

describe("nome da tela pelo endereço", () => {
  it("todo item do menu tem o próprio nome", () => {
    for (const item of flatten(NAV)) expect(rotuloDaTela(item.to), item.to).toBe(item.label);
  });

  it("o mais específico vence, o dinâmico herda e o desconhecido é Painel", () => {
    expect(rotuloDaTela("/admin/")).toBe("Dashboard");
    expect(rotuloDaTela("/admin/financeiro/cartoes")).toBe("Cartões / Pagamentos");
    expect(rotuloDaTela("/admin/clientes/abc")).toBe("Clientes");
    expect(rotuloDaTela("/admin/nada")).toBe("Painel");
  });
});
