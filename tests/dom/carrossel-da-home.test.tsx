// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, ...resto }: { to: string; children: ReactNode }) => (
    <a href={to} {...resto}>
      {children}
    </a>
  ),
}));

import { CarrosselDaHome } from "@/components/marketing/carrossel-da-home";

const estados = () =>
  screen
    .getAllByRole("group", { hidden: true })
    .filter((g) => g.getAttribute("aria-roledescription") === "slide")
    .map((g) => g.getAttribute("data-estado"));

const menosMovimento = (reduz: boolean) => vi.stubGlobal("matchMedia", () => ({ matches: reduz }));

const tela = (
  <CarrosselDaHome>
    <input aria-label="busca" />
  </CarrosselDaHome>
);

describe("carrossel do topo da home", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    menosMovimento(false);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const passar = (ms = 6000) => act(() => vi.advanceTimersByTime(ms));

  it("começa na primeira tela, sem animar, sem h1 dentro das telas e com as outras inertes", () => {
    const { container } = render(tela);
    expect(estados()).toEqual(["ativo", "oculto", "oculto"]);
    expect(container.querySelector("[data-anima]")).toBeNull();
    expect(container.querySelectorAll("h1")).toHaveLength(0);
    const inertes = container.querySelectorAll("[inert]");
    expect(inertes).toHaveLength(2);
  });

  it("troca sozinho a cada 6 segundos e volta ao começo", () => {
    render(tela);
    passar(5999);
    expect(estados()).toEqual(["ativo", "oculto", "oculto"]);
    passar(1);
    expect(estados()).toEqual(["saindo", "ativo", "oculto"]);
    passar();
    passar();
    expect(estados()).toEqual(["ativo", "oculto", "saindo"]);
  });

  it("o botão de pausar para a troca e o de tocar retoma", () => {
    render(tela);
    fireEvent.click(screen.getByRole("button", { name: "Pausar o carrossel" }));
    passar(30_000);
    expect(estados()).toEqual(["ativo", "oculto", "oculto"]);
    fireEvent.click(screen.getByRole("button", { name: "Tocar o carrossel" }));
    passar();
    expect(estados()[1]).toBe("ativo");
  });

  it("para enquanto a pessoa está na busca, que não faz parte das telas", () => {
    render(tela);
    fireEvent.focus(screen.getByRole("textbox", { name: "busca" }));
    passar(30_000);
    expect(estados()[0]).toBe("ativo");
  });

  it("setas, pontos e arrastar escolhem a tela e marcam o ponto atual", () => {
    render(tela);
    fireEvent.click(screen.getByRole("button", { name: "Destaque anterior" }));
    expect(estados()[2]).toBe("ativo");
    fireEvent.click(screen.getByRole("button", { name: "Ir para o destaque 2" }));
    expect(estados()[1]).toBe("ativo");
    expect(
      screen.getByRole("button", { name: "Ir para o destaque 2" }).getAttribute("aria-current"),
    ).toBe("true");
    const area = document.querySelector("[aria-live]")!;
    fireEvent.touchStart(area, { touches: [{ clientX: 200 }] });
    fireEvent.touchEnd(area, { changedTouches: [{ clientX: 80 }] });
    expect(estados()[2]).toBe("ativo");
  });

  it("foco nos controles também para; no botão de tocar a troca continua", () => {
    render(tela);
    fireEvent.focus(screen.getByRole("button", { name: "Próximo destaque" }));
    passar(30_000);
    expect(estados()[0]).toBe("ativo");
    fireEvent.focus(screen.getByRole("button", { name: "Pausar o carrossel" }));
    passar();
    expect(estados()[1]).toBe("ativo");
  });

  it("quem pede menos movimento começa parado", () => {
    menosMovimento(true);
    render(tela);
    passar(30_000);
    expect(estados()[0]).toBe("ativo");
    expect(screen.getByRole("button", { name: "Tocar o carrossel" })).toBeTruthy();
  });
});
