// A calculadora mostra só a conta dos números da pessoa: mês, ano e a fórmula escrita.
// Vazio, zero, vírgula, ponto, limites e texto inválido; nada sai do navegador.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { custoDasFaltas, faltasDoCampo } from "@/lib/comum/custo-das-faltas";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, ...resto }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) => {
    const { search: _search, ...a } = resto as Record<string, unknown>;
    return (
      <a href={to} {...a}>
        {children}
      </a>
    );
  },
}));

const { CalculadoraDeFaltas } = await import("@/components/marketing/calculadora-de-faltas");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const faltas = () => screen.getByLabelText("Faltas por semana");
const preco = () => screen.getByLabelText("Preço médio do atendimento (R$)");
const preencher = (f: string, p: string) => {
  fireEvent.change(faltas(), { target: { value: f } });
  fireEvent.change(preco(), { target: { value: p } });
};
const texto = () => (document.body.textContent ?? "").replace(/\u00a0/g, " ");
const vazio = "Preencha os dois campos";

describe("conta das faltas", () => {
  it("52 semanas no ano e o ano dividido por 12 no mês", () => {
    expect(custoDasFaltas(3, 5000)).toEqual({ mes: 65000, ano: 780000 });
    expect(custoDasFaltas(15, 5000)).toEqual({ mes: 325000, ano: 3900000 });
    expect(custoDasFaltas(1, 3333)).toEqual({ mes: 14443, ano: 173316 });
  });

  it("lê só inteiro até o teto", () => {
    expect(faltasDoCampo("  ")).toBeNull();
    expect(faltasDoCampo("0")).toBe(0);
    expect(faltasDoCampo("500")).toBe(500);
    for (const ruim of ["501", "-1", "2,5", "2.5", "abc", "1e3"]) {
      expect(faltasDoCampo(ruim)).toBeNaN();
    }
  });
});

describe("calculadora na tela", () => {
  it("vazia, pede os dois números", () => {
    render(<CalculadoraDeFaltas />);
    expect(texto()).toContain(vazio);
    fireEvent.change(faltas(), { target: { value: "3" } });
    expect(texto()).toContain(vazio);
  });

  it("mostra mês, ano e a conta, com vírgula ou ponto no preço", () => {
    render(<CalculadoraDeFaltas />);
    for (const valor of ["50", "50,00", "50.00", "R$ 50,00"]) {
      preencher("3", valor);
      expect(texto()).toContain(
        "3 faltas por semana, a R$ 50,00 cada, vezes 52 semanas, dão R$ 7.800,00 no ano",
      );
      expect(texto()).toContain("R$ 650,00 no mês");
    }
    preencher("1", "1.500");
    expect(texto()).toContain("1 falta por semana, a R$ 1.500,00 cada");
  });

  it("zero é valor: mostra R$ 0,00", () => {
    render(<CalculadoraDeFaltas />);
    preencher("0", "50");
    expect(texto()).toContain("R$ 0,00 no mês");
  });

  it("acima do limite ou inválido não calcula e diz o porquê no campo", () => {
    render(<CalculadoraDeFaltas />);
    preencher("501", "50");
    expect(faltas()).toHaveAttribute("aria-invalid", "true");
    expect(texto()).toContain("de 0 a 500");
    expect(texto()).toContain(vazio);
    preencher("3", "10.000,01");
    expect(preco()).toHaveAttribute("aria-invalid", "true");
    expect(texto()).toContain(vazio);
    preencher("3", "1,234.56");
    expect(texto()).toContain(vazio);
  });

  it("o resultado é anunciado com educação e nada é enviado nem guardado", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const guardar = vi.spyOn(Storage.prototype, "setItem");
    render(<CalculadoraDeFaltas />);
    preencher("3", "50");
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toContain("no mês.");
    expect(document.querySelector("form")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(guardar).not.toHaveBeenCalled();
    guardar.mockRestore();
    expect(screen.getByRole("link", { name: /^Testar grátis/ })).toHaveAttribute("href", "/login");
  });
});
