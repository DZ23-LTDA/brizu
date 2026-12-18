// O subtítulo abaixo do logo acompanha a aba ativa do topo ("Sou empresa ou profissional" ×
// "Sou cliente"), já no HTML do servidor e ao alternar.
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const rota = vi.hoisted(() => ({ caminho: "/" }));
vi.mock("@tanstack/react-router", () => ({
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({ location: { pathname: rota.caminho } }),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@/components/theme-context", () => ({
  useTheme: () => ({ theme: "light", setTheme() {} }),
}));

const { PublicHeader } = await import("@/components/public/public-header");

const EMPRESA = "Agenda e gestão sem complicação";
const CLIENTE = "Agendamento rápido, sem complicação";

afterEach(cleanup);

describe("subtítulo do cabeçalho conforme a aba", () => {
  it.each([
    ["/", EMPRESA, CLIENTE],
    ["/planos", EMPRESA, CLIENTE],
    ["/sou-cliente", CLIENTE, EMPRESA],
  ])("em %s, também no HTML do servidor", (caminho, certo, errado) => {
    rota.caminho = caminho;
    const html = renderToString(<PublicHeader />);
    expect(html).toContain(certo);
    expect(html).not.toContain(errado);
  });

  it("troca ao alternar de aba", () => {
    rota.caminho = "/";
    const { rerender } = render(<PublicHeader />);
    expect(screen.getByText(EMPRESA)).toBeTruthy();

    rota.caminho = "/sou-cliente";
    rerender(<PublicHeader />);
    expect(screen.getByText(CLIENTE)).toBeTruthy();
    expect(screen.queryByText(EMPRESA)).toBeNull();
  });
});
