import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * O botão "Testar grátis" nas variantes que existem: com ou sem o ícone de loja,
 * no formato padrão ou no largo (cartão do retorno, em /planos). Em todas, o
 * mesmo nome acessível e o mesmo destino: o cadastro.
 */
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    search,
    children,
    ...rest
  }: {
    to: string;
    search?: Record<string, unknown>;
    children: React.ReactNode;
  }) => (
    <a href={to} data-search={JSON.stringify(search ?? {})} {...rest}>
      {children}
    </a>
  ),
}));

const { BotaoTestarGratis } = await import("@/components/public/botao-testar-gratis");
const { TRIAL_LABEL } = await import("@/lib/financeiro/billing/trial");

afterEach(cleanup);

const NOME = `Testar grátis por ${TRIAL_LABEL}`;

describe('botão "Testar grátis"', () => {
  it.each([
    ["padrão", <BotaoTestarGratis key="a" />],
    ["padrão com ícone", <BotaoTestarGratis key="b" icone />],
    ["largo", <BotaoTestarGratis key="c" formato="largo" />],
  ])("%s: mesmo nome acessível e mesmo destino", (_nome, botao) => {
    render(botao);
    const link = screen.getByRole("link", { name: NOME });
    expect(link.getAttribute("href")).toBe("/login");
    expect(link.getAttribute("data-search")).toBe('{"cadastro":true}');
    // as mesmas cores em toda variante
    expect(link.className).toContain("bg-gold");
    expect(link.className).toContain("text-gold-foreground");
    expect(link.className).toContain("hover:bg-gold/90");
  });

  it("o ícone é decorativo e só aparece quando pedido", () => {
    const { container, rerender } = render(<BotaoTestarGratis />);
    expect(container.querySelector("svg")).toBeNull();
    rerender(<BotaoTestarGratis icone />);
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("o formato largo ocupa a largura do cartão; o padrão não", () => {
    const { rerender } = render(<BotaoTestarGratis formato="largo" />);
    expect(screen.getByRole("link", { name: NOME }).className).toMatch(/\bw-full\b/);
    expect(screen.getByRole("link", { name: NOME }).className).toMatch(/\bh-14\b/);
    rerender(<BotaoTestarGratis />);
    expect(screen.getByRole("link", { name: NOME }).className).not.toMatch(/\bw-full\b/);
  });
});
