import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

// Link do router vira <a> simples: a vitrine não depende de rota para girar.
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

import { VitrineSistema } from "@/components/marketing/vitrine-sistema";
import { textoDoLembrete } from "@/lib/lembrete-texto";
import { MARCA } from "@/lib/infra/marca";

let avisarIntersecao: ((visivel: boolean) => void) | null = null;

class IOFalso {
  constructor(cb: IntersectionObserverCallback) {
    avisarIntersecao = (visivel) =>
      cb([{ isIntersecting: visivel } as IntersectionObserverEntry], this as never);
  }
  observe() {}
  disconnect() {}
  unobserve() {}
  takeRecords() {
    return [];
  }
}

function abaAtiva() {
  const tablist = screen.getByRole("tablist", { name: "Partes do sistema" });
  return tablist.querySelector('[aria-selected="true"]')?.textContent;
}

function definirVisibilidade(estado: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => estado });
}

describe("Vitrine da home: carrossel das abas", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("IntersectionObserver", IOFalso);
    // jsdom não tem matchMedia: tela estreita (sem fios) e sem "menos movimento"
    vi.stubGlobal(
      "matchMedia",
      (q: string) =>
        ({
          matches: false,
          media: q,
          addEventListener() {},
          removeEventListener() {},
          addListener() {},
          removeListener() {},
        }) as unknown as MediaQueryList,
    );
    definirVisibilidade("visible");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    avisarIntersecao = null;
  });

  it("a prévia do lembrete é o texto que o job envia (textoDoLembrete), não um texto à parte", () => {
    render(<VitrineSistema />);
    const esperado = textoDoLembrete({
      cliente: "Marina",
      loja: { name: "Studio Bela", latitude: -15.7633, longitude: -48.2789 },
      quando: "amanhã",
      dataHora: "10/12 às 16:30",
      temConta: true,
      origem: MARCA.origem,
      pedirConfirmacao: true,
      linkDoHorario: `${MARCA.origem}/horario#t=exemplo`,
    });
    expect(screen.getByTestId("vitrine-lembrete").textContent).toBe(esperado);
    // e ela carrega o mapa e o link de remarcar, como o lembrete de verdade
    expect(esperado).toContain("Como chegar: https://www.google.com/maps/dir/");
    expect(esperado).toContain(`Pelo app: ${MARCA.origem}/app`);
    expect(screen.queryByText(/Sofia/)).toBeNull();
  });

  it("avança sozinho a cada 6 s quando a vitrine está na tela", () => {
    render(<VitrineSistema />);
    expect(abaAtiva()).toBe("Lembretes no WhatsApp");
    act(() => avisarIntersecao?.(true));
    act(() => vi.advanceTimersByTime(6_000));
    expect(abaAtiva()).toBe("Agenda");
    act(() => vi.advanceTimersByTime(6_000));
    expect(abaAtiva()).toBe("Sinal antecipado");
  });

  it("sem IntersectionObserver não gira sozinha (não dá para saber se está na tela)", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    render(<VitrineSistema />);
    act(() => vi.advanceTimersByTime(30_000));
    expect(abaAtiva()).toBe("Lembretes no WhatsApp");
    fireEvent.click(screen.getByRole("tab", { name: /Agenda/ }));
    expect(abaAtiva()).toBe("Agenda");
  });

  it("fora da tela não avança", () => {
    render(<VitrineSistema />);
    act(() => avisarIntersecao?.(false));
    act(() => vi.advanceTimersByTime(20_000));
    expect(abaAtiva()).toBe("Lembretes no WhatsApp");
  });

  it("montada em aba do navegador já oculta não avança até ficar visível", () => {
    definirVisibilidade("hidden");
    render(<VitrineSistema />);
    act(() => avisarIntersecao?.(true));
    act(() => vi.advanceTimersByTime(20_000));
    expect(abaAtiva()).toBe("Lembretes no WhatsApp");

    definirVisibilidade("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    act(() => vi.advanceTimersByTime(6_000));
    expect(abaAtiva()).toBe("Agenda");
  });

  it("clicar numa aba para a troca de vez; só o botão Continuar religa", () => {
    render(<VitrineSistema />);
    act(() => avisarIntersecao?.(true));
    const caixa = screen.getByRole("tab", { name: /Caixa e comissões/ });
    fireEvent.pointerDown(caixa);
    fireEvent.click(caixa);
    expect(abaAtiva()).toBe("Caixa e comissões");
    act(() => vi.advanceTimersByTime(30_000));
    expect(abaAtiva()).toBe("Caixa e comissões");

    // como no navegador: o mouse entra na vitrine para chegar ao botão
    const wrapper = screen.getByRole("tablist", { name: "Partes do sistema" }).parentElement!
      .parentElement!;
    fireEvent.pointerEnter(wrapper);
    const continuar = screen.getByRole("button", { name: "Continuar a troca automática das abas" });
    fireEvent.pointerDown(continuar);
    fireEvent.focus(continuar);
    fireEvent.click(continuar);
    expect(screen.getByRole("button", { name: "Pausar a troca automática das abas" })).toBeTruthy();
    act(() => vi.advanceTimersByTime(6_000));
    expect(abaAtiva()).toBe("Vitrine no Brizu");
  });

  it("foco de teclado no botão Pausar segura a troca enquanto estiver nele", () => {
    render(<VitrineSistema />);
    act(() => avisarIntersecao?.(true));
    const pausar = screen.getByRole("button", { name: "Pausar a troca automática das abas" });
    fireEvent.focus(pausar);
    act(() => vi.advanceTimersByTime(20_000));
    expect(abaAtiva()).toBe("Lembretes no WhatsApp");
    fireEvent.blur(pausar);
    act(() => vi.advanceTimersByTime(6_000));
    expect(abaAtiva()).toBe("Agenda");
  });

  it("quem pede menos movimento não tem troca automática", () => {
    vi.stubGlobal(
      "matchMedia",
      (q: string) =>
        ({
          matches: q.includes("prefers-reduced-motion"),
          media: q,
          addEventListener() {},
          removeEventListener() {},
          addListener() {},
          removeListener() {},
        }) as unknown as MediaQueryList,
    );
    render(<VitrineSistema />);
    act(() => avisarIntersecao?.(true));
    act(() => vi.advanceTimersByTime(30_000));
    expect(abaAtiva()).toBe("Lembretes no WhatsApp");
  });

  it.each([
    ["addEventListener", true],
    ["addListener (navegador antigo)", false],
  ])("ligar o menos movimento com a página aberta para a troca (%s)", (_nome, moderno) => {
    let reduzir = false;
    const ouvintes = new Set<() => void>();
    vi.stubGlobal("matchMedia", (q: string) => {
      const m: Record<string, unknown> = {
        get matches() {
          return q.includes("prefers-reduced-motion") ? reduzir : false;
        },
        media: q,
        addListener: (f: () => void) => ouvintes.add(f),
        removeListener: (f: () => void) => ouvintes.delete(f),
      };
      if (moderno) {
        m.addEventListener = (_t: string, f: () => void) => ouvintes.add(f);
        m.removeEventListener = (_t: string, f: () => void) => ouvintes.delete(f);
      }
      return m as unknown as MediaQueryList;
    });
    render(<VitrineSistema />);
    act(() => avisarIntersecao?.(true));
    act(() => vi.advanceTimersByTime(6_000));
    expect(abaAtiva()).toBe("Agenda");

    reduzir = true;
    act(() => ouvintes.forEach((f) => f()));
    act(() => vi.advanceTimersByTime(30_000));
    expect(abaAtiva()).toBe("Agenda");
  });

  it("abas e botão de pausar têm alvo de 44 px em tela de toque", () => {
    render(<VitrineSistema />);
    for (const aba of screen.getAllByRole("tab")) {
      expect(aba.className).toContain("any-pointer-coarse:min-h-11");
    }
    const pausar = screen.getByRole("button", { name: "Pausar a troca automática das abas" });
    expect(pausar.className).toContain("any-pointer-coarse:h-11");
    expect(pausar.className).toContain("any-pointer-coarse:w-11");
  });

  it("mouse em cima segura a troca só enquanto estiver lá", () => {
    render(<VitrineSistema />);
    act(() => avisarIntersecao?.(true));
    const tablist = screen.getByRole("tablist", { name: "Partes do sistema" });
    fireEvent.pointerEnter(tablist.parentElement!.parentElement!);
    act(() => vi.advanceTimersByTime(20_000));
    expect(abaAtiva()).toBe("Lembretes no WhatsApp");
    fireEvent.pointerLeave(tablist.parentElement!.parentElement!);
    act(() => vi.advanceTimersByTime(6_000));
    expect(abaAtiva()).toBe("Agenda");
  });
});
