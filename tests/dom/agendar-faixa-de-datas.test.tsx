// @vitest-environment jsdom
// PH-06: a faixa de datas do /agendar mostra o dia escolhido: marca a seleção com aria-pressed, o dia de hoje com aria-current="date" e rola até ele
// (ao montar e ao trocar), só na horizontal.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<object>()),
  useServerFn: () => vi.fn(() => new Promise(() => {})),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => new Promise(() => {}) }) }) },
}));

const { StepDate } = await import("@/components/booking-wizard/BookingWizardSteps");

const rolagens: Array<{ texto: string; opcoes: unknown }> = [];
beforeEach(() => {
  rolagens.length = 0;
  Element.prototype.scrollIntoView = function (this: Element, opcoes?: unknown) {
    rolagens.push({ texto: this.textContent ?? "", opcoes });
  };
});
afterEach(cleanup);

function dias() {
  return screen.getAllByRole("button").filter((b) => b.className.includes("min-w-[64px]"));
}

describe("faixa de datas do agendamento (PH-06)", () => {
  it("sem dia escolhido, nenhum botão está selecionado e nada rola; só hoje é o atual", () => {
    render(<StepDate date={null} onPick={() => {}} />);
    expect(dias().some((b) => b.getAttribute("aria-pressed") === "true")).toBe(false);
    expect(dias().filter((b) => b.getAttribute("aria-current") === "date")).toHaveLength(1);
    expect(rolagens).toHaveLength(0);
  });

  it("dia escolhido diferente de hoje: aria-pressed só nele, aria-current só em hoje, e a faixa rola até ele no centro, sem pular a página", () => {
    const sexto = new Date();
    sexto.setDate(sexto.getDate() + 5);
    render(<StepDate date={sexto} onPick={() => {}} />);
    const escolhidos = dias().filter((b) => b.getAttribute("aria-pressed") === "true");
    const atuais = dias().filter((b) => b.getAttribute("aria-current") === "date");
    expect(escolhidos).toHaveLength(1);
    expect(atuais).toHaveLength(1);
    expect(escolhidos[0]).not.toBe(atuais[0]);
    expect(rolagens).toHaveLength(1);
    expect(rolagens[0]!.opcoes).toEqual({ inline: "center", block: "nearest" });
    expect(rolagens[0]!.texto).toBe(escolhidos[0]!.textContent);
  });

  it("dia escolhido igual a hoje: o mesmo botão é o atual e o selecionado", () => {
    render(<StepDate date={new Date()} onPick={() => {}} />);
    const escolhidos = dias().filter((b) => b.getAttribute("aria-pressed") === "true");
    expect(escolhidos).toHaveLength(1);
    expect(escolhidos[0]!.getAttribute("aria-current")).toBe("date");
  });

  it("ao trocar o dia, rola de novo até o novo e a seleção acompanha", () => {
    const a = new Date();
    a.setDate(a.getDate() + 2);
    const b = new Date();
    b.setDate(b.getDate() + 6);
    const r = render(<StepDate date={a} onPick={() => {}} />);
    r.rerender(<StepDate date={b} onPick={() => {}} />);
    expect(rolagens).toHaveLength(2);
    expect(rolagens[1]!.texto).not.toBe(rolagens[0]!.texto);
    expect(dias().filter((x) => x.getAttribute("aria-pressed") === "true")).toHaveLength(1);
  });
});
