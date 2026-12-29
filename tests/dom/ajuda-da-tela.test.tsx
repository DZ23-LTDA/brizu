import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const rota = vi.hoisted(() => ({ atual: "/admin/agenda", papel: "owner" }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [{ kind: "admin", shopId: "loja-1", role: rota.papel }] }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({ location: { pathname: rota.atual } }),
}));

import { AjudaDaTela } from "@/components/admin/ajuda-da-tela";

afterEach(() => {
  cleanup();
  rota.atual = "/admin/agenda";
  rota.papel = "owner";
});

describe("AjudaDaTela", () => {
  it("nasce recolhida, com o texto da tela e o caminho para mais ajuda", () => {
    const { container } = render(<AjudaDaTela shopId="loja-1" />);
    expect(screen.getByText("Como usar esta tela")).toBeInTheDocument();
    expect(container.querySelector("details")).not.toHaveAttribute("open");
    expect(screen.getByText("É o calendário dos horários marcados.")).toBeInTheDocument();
    expect(screen.getByRole("link", { hidden: true })).toHaveAttribute("href", "/ajuda");
  });

  it("tela sem texto: nada", () => {
    rota.atual = "/admin/checkin-qr/123";
    const { container } = render(<AjudaDaTela shopId="loja-1" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("na área do profissional aparece sem depender de papel do painel", () => {
    rota.atual = "/professional/agenda";
    rota.papel = "";
    render(<AjudaDaTela />);
    expect(screen.getByText("Mostra os seus horários dos próximos 14 dias.")).toBeInTheDocument();
  });

  it.each([
    ["", "/admin/agenda"], // papel ainda carregando: fechada
    ["reception", "/admin/financeiro"],
    ["manager", "/admin/configuracoes"],
  ])("%s não vê a ajuda de %s, que não abre", (papel, caminho) => {
    rota.papel = papel;
    rota.atual = caminho;
    const { container } = render(<AjudaDaTela shopId="loja-1" />);
    expect(container).toBeEmptyDOMElement();
  });
});
