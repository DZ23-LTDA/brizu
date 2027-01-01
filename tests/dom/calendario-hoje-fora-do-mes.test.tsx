// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Calendar } from "@/components/ui/calendar";

// "Hoje" pinta o fundo coral (accent) e "dia de outro mês" pinta o texto de cinza: quando o mesmo dia é os dois
// (31/12 visto em janeiro), o cinza sobre coral dava 2,42 de contraste no tema claro. Hoje tem de levar o texto
// do próprio fundo, com especificidade maior que a da classe de dia de outro mês.
describe("calendário: hoje que é de outro mês", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("o texto de hoje segue o fundo de destaque, não o cinza de outro mês", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-31T12:00:00"));

    const { container } = render(
      <Calendar mode="single" month={new Date("2027-01-01T00:00:00")} />,
    );

    const hoje = container.querySelector('td[data-today="true"]');
    expect(hoje?.getAttribute("data-outside")).toBe("true");
    expect(hoje?.className).toContain("data-[today=true]:text-accent-foreground");
  });

  it("hoje selecionado: a cor do selecionado fica no próprio botão e não muda", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-31T12:00:00"));

    const { container } = render(
      <Calendar mode="single" selected={new Date("2026-12-31T00:00:00")} />,
    );

    const botao = container.querySelector('td[data-today="true"] button');
    expect(botao?.getAttribute("data-selected-single")).toBe("true");
    expect(botao?.className).toContain("data-[selected-single=true]:text-primary-foreground");
    expect(botao?.className).toContain("data-[selected-single=true]:bg-primary");
  });
});
