import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TimelineDay } from "@/components/agenda/timeline-day";

// A grade da agenda é UM ponto de Tab (roving tabindex, padrão grid do ARIA): ↑/↓ mudam o horário, ←/→ o
// profissional, Home/End e PageUp/PageDown andam mais longe, Enter agenda (ou abre o atendimento).

afterEach(cleanup);

const OCUPA_0915 = {
  id: "ag-1",
  // 09:15 a 09:45 em São Paulo (UTC-3)
  starts_at: "2031-11-10T12:15:00.000Z",
  ends_at: "2031-11-10T12:45:00.000Z",
  status: "confirmed" as const,
  price: 50,
  professional_id: "prof-1",
  professional: { name: "Bia" },
  service: { name: "Corte" },
  client: { name: "Ana", phone: "11999999999" },
};

function montar(
  opcoes: Partial<React.ComponentProps<typeof TimelineDay>> = {},
  profissionais = [
    { id: "prof-1", name: "Bia" },
    { id: "prof-2", name: "Caio" },
  ],
) {
  const aoClicarSlot = vi.fn();
  const aoClicarAtendimento = vi.fn();
  const props = {
    date: "2031-11-10",
    professionals: profissionais,
    appointments: [OCUPA_0915],
    blocks: [],
    startHour: 9,
    endHour: 11,
    onSlotClick: aoClicarSlot,
    onApptClick: aoClicarAtendimento,
    ...opcoes,
  };
  const r = render(<TimelineDay fuso="America/Sao_Paulo" {...props} />);
  return { r, props, aoClicarSlot, aoClicarAtendimento };
}

const celula = (nome: string) => screen.getByRole("gridcell", { name: nome });
const tecla = (el: HTMLElement, key: string, extra: Record<string, unknown> = {}) =>
  fireEvent.keyDown(el, { key, ...extra });

describe("Grade da agenda por teclado", () => {
  it("é UM ponto de Tab: só uma célula tem tabIndex 0 (o primeiro horário livre do primeiro profissional)", () => {
    montar();
    const comTab = screen.getAllByRole("gridcell").filter((c) => c.tabIndex === 0);
    expect(comTab).toHaveLength(1);
    expect(comTab[0]!.getAttribute("aria-label")).toBe("Bia, 09:00, livre");
    expect(comTab[0]!.getAttribute("aria-selected")).toBe("true");
    // a grade é anunciada com a instrução
    const grade = screen.getByRole("grid", { name: "Grade de horários do dia" });
    const instrucao = document.getElementById(grade.getAttribute("aria-describedby")!);
    expect(instrucao?.textContent).toMatch(/Setas para cima e para baixo mudam o horário/);
    expect(instrucao?.textContent).toMatch(/Enter agenda/);
  });

  it("a ativa de partida pula o ocupado: se o 09:00 está ocupado, começa no primeiro livre", () => {
    montar({
      appointments: [
        {
          ...OCUPA_0915,
          id: "ag-0",
          starts_at: "2031-11-10T12:00:00.000Z",
          ends_at: "2031-11-10T12:30:00.000Z",
        },
      ],
    });
    const comTab = screen.getAllByRole("gridcell").filter((c) => c.tabIndex === 0);
    expect(comTab[0]!.getAttribute("aria-label")).toBe("Bia, 09:30, livre");
  });

  it("↓ e ↑ mudam o horário na mesma coluna; o foco e o tabIndex acompanham", () => {
    montar();
    const inicio = celula("Bia, 09:00, livre");
    inicio.focus();
    tecla(inicio, "ArrowDown");
    const proxima = celula("Bia, 09:15, ocupado: Ana (Corte)");
    expect(document.activeElement).toBe(proxima);
    expect(proxima.tabIndex).toBe(0);
    expect(inicio.tabIndex).toBe(-1);
    expect(screen.getAllByRole("gridcell").filter((c) => c.tabIndex === 0)).toHaveLength(1);
    tecla(proxima, "ArrowUp");
    expect(document.activeElement).toBe(inicio);
    // nas pontas, não passa
    tecla(inicio, "ArrowUp");
    expect(document.activeElement).toBe(inicio);
  });

  it("← e → mudam o profissional no mesmo horário, sem passar das pontas", () => {
    montar();
    const bia = celula("Bia, 09:00, livre");
    bia.focus();
    tecla(bia, "ArrowRight");
    const caio = celula("Caio, 09:00, livre");
    expect(document.activeElement).toBe(caio);
    tecla(caio, "ArrowRight");
    expect(document.activeElement).toBe(caio);
    tecla(caio, "ArrowLeft");
    expect(document.activeElement).toBe(bia);
    tecla(bia, "ArrowLeft");
    expect(document.activeElement).toBe(bia);
  });

  it("Home/End vão ao primeiro e ao último horário da coluna; Ctrl+Home/Ctrl+End, à primeira e à última célula", () => {
    montar();
    const bia9 = celula("Bia, 09:00, livre");
    bia9.focus();
    tecla(bia9, "End");
    const ultimaBia = celula("Bia, 10:45, livre");
    expect(document.activeElement).toBe(ultimaBia);
    tecla(ultimaBia, "Home");
    expect(document.activeElement).toBe(bia9);
    tecla(bia9, "End", { ctrlKey: true });
    expect(document.activeElement).toBe(celula("Caio, 10:45, livre"));
    tecla(document.activeElement as HTMLElement, "Home", { ctrlKey: true });
    expect(document.activeElement).toBe(bia9);
  });

  it("PageDown e PageUp andam uma hora (4 quartos)", () => {
    montar();
    const inicio = celula("Bia, 09:00, livre");
    inicio.focus();
    tecla(inicio, "PageDown");
    const umaHora = celula("Bia, 10:00, livre");
    expect(document.activeElement).toBe(umaHora);
    tecla(umaHora, "PageDown");
    expect(document.activeElement).toBe(celula("Bia, 10:45, livre"));
    tecla(document.activeElement as HTMLElement, "PageUp");
    expect(document.activeElement).toBe(celula("Bia, 09:45, livre"));
  });

  it("Enter numa célula livre abre o Novo naquele horário e profissional; numa ocupada, o atendimento", () => {
    const { aoClicarSlot, aoClicarAtendimento } = montar();
    const livre = celula("Caio, 09:30, livre");
    livre.focus();
    // Enter num <button> vira clique no navegador; o jsdom não o sintetiza: o clique é o mesmo caminho
    fireEvent.click(livre);
    expect(aoClicarSlot).toHaveBeenCalledWith("prof-2", "09:30");
    fireEvent.click(celula("Bia, 09:15, ocupado: Ana (Corte)"));
    expect(aoClicarAtendimento).toHaveBeenCalledWith("ag-1");
    expect(aoClicarSlot).toHaveBeenCalledTimes(1);
  });

  it("o mouse também move a ativa (clique ou foco numa célula)", () => {
    montar();
    const alvo = celula("Caio, 10:15, livre");
    act(() => alvo.focus());
    expect(alvo.tabIndex).toBe(0);
    expect(celula("Bia, 09:00, livre").tabIndex).toBe(-1);
  });

  it("trocar de dia devolve a ativa ao primeiro livre, sem prender num índice que não existe", () => {
    const { r, props } = montar();
    const ultima = celula("Bia, 10:45, livre");
    act(() => ultima.focus());
    expect(ultima.tabIndex).toBe(0);
    // outro dia, com expediente mais curto (só 2 quartos de hora): o índice 7 não existe mais
    r.rerender(
      <TimelineDay
        fuso="America/Sao_Paulo"
        {...props}
        date="2031-11-11"
        startHour={9}
        endHour={9.5}
        appointments={[]}
      />,
    );
    const comTab = screen.getAllByRole("gridcell").filter((c) => c.tabIndex === 0);
    expect(comTab).toHaveLength(1);
    expect(comTab[0]!.getAttribute("aria-label")).toBe("Bia, 09:00, livre");
  });

  it("se a célula com foco some na troca de dia, o foco vai para a nova ativa (não cai no body)", () => {
    const { r, props } = montar();
    const ultima = celula("Bia, 10:45, livre");
    act(() => ultima.focus());
    expect(document.activeElement).toBe(ultima);
    r.rerender(
      <TimelineDay
        fuso="America/Sao_Paulo"
        {...props}
        date="2031-11-11"
        startHour={9}
        endHour={9.5}
        appointments={[]}
      />,
    );
    expect(document.activeElement).toBe(celula("Bia, 09:00, livre"));
  });

  it("trocar de dia com o índice ainda existente: o foco vai para a nova ativa (foco e seleção não divergem)", () => {
    const { r, props } = montar();
    const meio = celula("Bia, 10:00, livre");
    act(() => meio.focus());
    expect(meio.getAttribute("aria-selected")).toBe("true");
    r.rerender(
      <TimelineDay fuso="America/Sao_Paulo" {...props} date="2031-11-11" appointments={[]} />,
    );
    const comTab = screen.getAllByRole("gridcell").filter((c) => c.tabIndex === 0);
    expect(comTab).toHaveLength(1);
    expect(comTab[0]!.getAttribute("aria-label")).toBe("Bia, 09:00, livre");
    expect(document.activeElement).toBe(comTab[0]);
    expect(comTab[0]!.getAttribute("aria-selected")).toBe("true");
  });

  it("só leitura: clicar num fundo ocupado não abre o atendimento (não é ação)", () => {
    const aoClicarAtendimento = vi.fn();
    render(
      <TimelineDay
        fuso="America/Sao_Paulo"
        date="2031-11-10"
        professionals={[{ id: "prof-1", name: "Bia" }]}
        appointments={[OCUPA_0915]}
        blocks={[]}
        startHour={9}
        endHour={10}
        onApptClick={aoClicarAtendimento}
      />,
    );
    for (const f of document.querySelectorAll<HTMLButtonElement>("button[data-celula]")) {
      fireEvent.click(f);
    }
    expect(aoClicarAtendimento).not.toHaveBeenCalled();
  });

  it("'Pular a grade' existe, só aparece com o foco e leva o foco para depois da grade", () => {
    montar();
    const pular = screen.getByRole("button", { name: "Pular a grade" });
    expect(pular.className).toMatch(/sr-only/);
    expect(pular.className).toMatch(/focus:not-sr-only/);
    pular.focus();
    fireEvent.click(pular);
    expect(document.activeElement).not.toBe(pular);
    expect(screen.getAllByRole("gridcell").includes(document.activeElement as HTMLElement)).toBe(
      false,
    );
  });

  it('sem nenhum profissional cadastrado, a grade usa a coluna "Sem profissional" e não quebra', () => {
    montar({ appointments: [] }, []);
    expect(screen.getByRole("gridcell", { name: "Sem profissional, 09:00, livre" })).toBeTruthy();
    expect(screen.getAllByRole("gridcell").filter((c) => c.tabIndex === 0)).toHaveLength(1);
  });

  it("cada profissional é uma linha com o nome, e a grade declara linhas e colunas", () => {
    montar();
    const grade = screen.getByRole("grid");
    expect(grade.getAttribute("aria-rowcount")).toBe("2");
    expect(grade.getAttribute("aria-colcount")).toBe("8");
    const linhas = screen.getAllByRole("row");
    expect(linhas.map((l) => l.getAttribute("aria-label"))).toEqual(["Bia", "Caio"]);
    expect(grade.getAttribute("aria-owns")).toBe(linhas.map((l) => l.id).join(" "));
  });
});
