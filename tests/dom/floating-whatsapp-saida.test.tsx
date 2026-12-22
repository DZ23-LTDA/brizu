import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** O balão de suporte sai com transição; com movimento reduzido, sai na hora. */
vi.mock("@tanstack/react-router", () => ({
  useRouterState: () => false,
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("@/components/logo-marca", () => ({ LogoMarca: () => <span /> }));

const { FloatingWhatsApp } = await import("@/components/public/FloatingWhatsApp");

const balao = () => document.querySelector<HTMLElement>("[data-saindo]");
const fechar = () =>
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Fechar aviso de suporte" }));
  });

describe("saída do balão de suporte", () => {
  let reduzido = false;
  beforeEach(() => {
    vi.useFakeTimers();
    reduzido = false;
    // tela de `sm` para cima: o cartão se abre sozinho, como convite
    vi.stubGlobal("matchMedia", (consulta: string) => ({
      matches:
        consulta === "(min-width: 640px)" ||
        (reduzido && consulta === "(prefers-reduced-motion: reduce)"),
    }));
    render(<FloatingWhatsApp />);
    act(() => vi.advanceTimersByTime(3_000));
    act(() => vi.advanceTimersByTime(2_000));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    // o convite abre uma vez por sessão: cada caso começa numa sessão nova
    window.sessionStorage.clear();
  });

  it("fica na árvore durante a transição e sai depois dela", () => {
    expect(balao()?.dataset.saindo).toBe("false");
    fechar();
    expect(balao()?.dataset.saindo).toBe("true");
    act(() => vi.advanceTimersByTime(199));
    expect(balao()).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(balao()).toBeNull();
    expect(screen.getByRole("button", { name: "Sofia, suporte do Brizu" })).toBeTruthy();
  });

  it("é um convite, não um alerta: não interrompe o leitor de tela", () => {
    expect(balao()).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("com movimento reduzido, sai na hora", () => {
    reduzido = true;
    fechar();
    expect(balao()).toBeNull();
  });
});
