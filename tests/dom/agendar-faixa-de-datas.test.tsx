// @vitest-environment jsdom
// PH-06: a faixa de datas do /agendar mostra o dia escolhido: marca a seleção com aria-pressed, o dia de hoje com aria-current="date" e rola até ele
// (ao montar e ao trocar), só na horizontal.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hojeNaLoja, somarDias } from "@/lib/shop-clock";

vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<object>()),
  useServerFn: () => vi.fn(() => new Promise(() => {})),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => new Promise(() => {}) }) }) },
}));

const { StepDate } = await import("@/components/booking-wizard/BookingWizardSteps");

// O "hoje" do produto é o da LOJA (America/Sao_Paulo), não o do relógio do processo (UTC no CI): entre
// 21h e 24h em São Paulo o UTC já está no dia seguinte. O relógio é FIXO e o dia esperado vem da mesma função
// de fuso do produto; só a Date é falsa (o intervalo de 1 min do componente e o React seguem reais).
const AGORA_PADRAO = new Date("2026-12-22T15:00:00-03:00");
/** O dia da loja como a faixa o entende: meia-noite LOCAL do dia (ano-mês-dia) da loja em `agora`. */
function diaDaLoja(agora: Date, somar = 0): Date {
  const [a, m, d] = somarDias(hojeNaLoja(agora, "America/Sao_Paulo"), somar).split("-").map(Number);
  return new Date(a!, m! - 1, d!);
}

const rolagens: Array<{ texto: string; opcoes: unknown }> = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AGORA_PADRAO);
  rolagens.length = 0;
  Element.prototype.scrollIntoView = function (this: Element, opcoes?: unknown) {
    rolagens.push({ texto: this.textContent ?? "", opcoes });
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function dias() {
  return screen.getAllByRole("button").filter((b) => b.className.includes("min-w-[64px]"));
}

describe("faixa de datas do agendamento (PH-06)", () => {
  it("sem dia escolhido, nenhum botão está selecionado e nada rola; só hoje é o atual", () => {
    render(<StepDate tz="America/Sao_Paulo" date={null} onPick={() => {}} />);
    expect(dias().some((b) => b.getAttribute("aria-pressed") === "true")).toBe(false);
    expect(dias().filter((b) => b.getAttribute("aria-current") === "date")).toHaveLength(1);
    expect(rolagens).toHaveLength(0);
  });

  it("dia escolhido diferente de hoje: aria-pressed só nele, aria-current só em hoje, e a faixa rola até ele no centro, sem pular a página", () => {
    render(<StepDate tz="America/Sao_Paulo" date={diaDaLoja(AGORA_PADRAO, 5)} onPick={() => {}} />);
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
    render(<StepDate tz="America/Sao_Paulo" date={diaDaLoja(AGORA_PADRAO)} onPick={() => {}} />);
    const escolhidos = dias().filter((b) => b.getAttribute("aria-pressed") === "true");
    expect(escolhidos).toHaveLength(1);
    expect(escolhidos[0]!.getAttribute("aria-current")).toBe("date");
  });

  // a borda do fuso: o mesmo instante é dias diferentes em UTC e na loja. O "hoje" da faixa tem de ser o da loja.
  it.each([
    ["23:30 em São Paulo (02:30 UTC do dia seguinte)", "2026-12-22T23:30:00-03:00", "2026-12-22"],
    ["00:30 em São Paulo (03:30 UTC)", "2026-12-23T00:30:00-03:00", "2026-12-23"],
    ["02:30 UTC (23:30 do dia anterior em São Paulo)", "2026-12-23T02:30:00Z", "2026-12-22"],
    ["03:30 UTC (00:30 do mesmo dia em São Paulo)", "2026-12-23T03:30:00Z", "2026-12-23"],
  ])("hoje é o dia da loja: %s", (_nome, instante, diaEsperado) => {
    vi.setSystemTime(new Date(instante));
    expect(hojeNaLoja(new Date(instante), "America/Sao_Paulo")).toBe(diaEsperado);
    render(
      <StepDate tz="America/Sao_Paulo" date={diaDaLoja(new Date(instante))} onPick={() => {}} />,
    );
    const atuais = dias().filter((b) => b.getAttribute("aria-current") === "date");
    expect(atuais).toHaveLength(1);
    // o dia de hoje é o primeiro oferecido, o escolhido e o do número da data da loja
    expect(dias()[0]).toBe(atuais[0]);
    expect(atuais[0]!.getAttribute("aria-pressed")).toBe("true");
    expect(atuais[0]!.textContent).toContain(String(Number(diaEsperado.slice(8))));
  });

  it("ao trocar o dia, rola de novo até o novo e a seleção acompanha", () => {
    const a = diaDaLoja(AGORA_PADRAO, 2);
    const b = diaDaLoja(AGORA_PADRAO, 6);
    const r = render(<StepDate tz="America/Sao_Paulo" date={a} onPick={() => {}} />);
    r.rerender(<StepDate tz="America/Sao_Paulo" date={b} onPick={() => {}} />);
    expect(rolagens).toHaveLength(2);
    expect(rolagens[1]!.texto).not.toBe(rolagens[0]!.texto);
    expect(dias().filter((x) => x.getAttribute("aria-pressed") === "true")).toHaveLength(1);
  });
});
