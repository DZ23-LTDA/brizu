import { readFileSync } from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TimelineDay } from "@/components/agenda/timeline-day";
import { CONSULTA_DO_CELULAR, useArrastoNaAgenda } from "@/hooks/use-arrasto-na-agenda";

// A1 da Agenda: no celular (tela estreita com ponteiro grosso) o arraste fica desligado,
// porque brigava com a rolagem; remarcar é pelo botão do detalhe. No desktop e no tablet
// o arraste continua como sempre.
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function simularTela(celular: boolean) {
  vi.stubGlobal("matchMedia", (consulta: string) => ({
    matches: consulta === CONSULTA_DO_CELULAR ? celular : false,
    media: consulta,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

function Sonda() {
  return <span>{useArrastoNaAgenda() ? "arrasta" : "sem arraste"}</span>;
}

const inicio = new Date("2031-11-10T12:00:00.000Z");
const dia = (onApptMove?: () => void) =>
  render(
    <TimelineDay
      fuso="America/Sao_Paulo"
      date="2031-11-10"
      professionals={[{ id: "prof-1", name: "Bia" }]}
      appointments={[
        {
          id: "ag-1",
          starts_at: inicio.toISOString(),
          ends_at: new Date(inicio.getTime() + 60 * 60_000).toISOString(),
          status: "confirmed",
          price: 50,
          professional_id: "prof-1",
          professional: { name: "Bia" },
          service: { name: "Corte" },
          client: { name: "Ana", phone: "11999999999" },
        },
      ]}
      blocks={[]}
      startHour={9}
      endHour={12}
      onApptMove={onApptMove}
    />,
  );

describe("arraste da agenda no celular", () => {
  it("a consulta do celular é tela estreita com ponteiro grosso", () => {
    // em pé (estreito) ou deitado (baixo): o celular deitado também briga com a rolagem
    expect(CONSULTA_DO_CELULAR).toBe(
      "(pointer: coarse) and (max-width: 767px), (pointer: coarse) and (max-height: 500px)",
    );
  });

  it("no desktop e no tablet o arraste fica ligado", () => {
    simularTela(false);
    render(<Sonda />);
    expect(screen.getByText("arrasta")).toBeTruthy();
  });

  it("no celular o arraste fica desligado", () => {
    simularTela(true);
    render(<Sonda />);
    expect(screen.getByText("sem arraste")).toBeTruthy();
  });

  it("Dia: o cartão só é arrastável fora do celular", () => {
    simularTela(false);
    dia(() => {});
    expect(screen.getByRole("button", { name: /Ana/ }).getAttribute("draggable")).toBe("true");
    cleanup();
    simularTela(true);
    dia(() => {});
    expect(screen.getByRole("button", { name: /Ana/ }).getAttribute("draggable")).toBe("false");
  });

  it("Dia sem a função de mover nunca é arrastável", () => {
    simularTela(false);
    dia();
    expect(screen.getByRole("button", { name: /Ana/ }).getAttribute("draggable")).toBe("false");
  });

  it("Semana: os sensores de arraste só existem fora do celular (guarda de fonte)", () => {
    // o dnd-kit da Semana não monta com jsdom: a regra é conferida no código
    const fonte = readFileSync("src/components/agenda/week-view.tsx", "utf8");
    expect(fonte).toContain("const arrasta = useArrastoNaAgenda();");
    expect(fonte).toContain("useSensors(...(arrasta ? [sensorDeArraste] : []))");
  });
});
