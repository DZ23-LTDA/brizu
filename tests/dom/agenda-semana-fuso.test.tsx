/**
 * A Semana da Agenda no fuso da LOJA (F2.2 do fuso por estabelecimento). Loja de Manaus: 23:30 de
 * segunda lá já é terça, 00:30, em Brasília. O cartão, a grade, o horário ao soltar e o "hoje"
 * seguem o relógio da loja, em qualquer fuso do aparelho.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (nome: string, args: unknown) => mocks.rpc(nome, args) },
}));
vi.mock("@/lib/google/google-calendar.functions", () => ({
  syncAppointmentToGoogle: () => Promise.resolve(),
}));
vi.mock("@/components/agenda/confirmar-conflito-google", () => ({
  ConfirmarConflitoGoogle: () => null,
}));
vi.mock("@dnd-kit/core", () => ({
  DndContext: ({
    children,
    onDragEnd,
  }: {
    children?: ReactNode;
    onDragEnd: (e: { active: { id: string }; over: { id: string } }) => void;
  }) => (
    <>
      <button onClick={() => onDragEnd({ active: { id: "a1" }, over: { id: "1:4" } })}>
        soltar a1
      </button>
      {children}
    </>
  ),
  PointerSensor: {},
  useSensor: () => null,
  useSensors: () => [],
  useDraggable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    transform: null,
    isDragging: false,
  }),
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
}));

import { SemanaEmLista } from "@/components/agenda/semana-em-lista";
import { useWeekStart } from "@/components/agenda/use-week-start";
import { WeekView } from "@/components/agenda/week-view";

const MANAUS = "America/Manaus";
const DOMINGO = "2026-12-06";
// segunda, 23:00 às 23:30 em Manaus (terça, 00:00 às 00:30, em Brasília)
const TARDE_DA_NOITE = {
  id: "a1",
  starts_at: "2026-12-08T03:00:00.000Z",
  ends_at: "2026-12-08T03:30:00.000Z",
  status: "confirmed",
  checked_in_at: null,
  price: 50,
  professional_id: "p1",
  service: { name: "Corte" },
  client: { name: "Ana" },
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  mocks.rpc.mockReset();
});

function diaNaLista(dia: string): HTMLElement {
  const el = screen.getAllByTestId("semana-dia").find((d) => d.dataset.dia === dia);
  if (!el) throw new Error(`dia ${dia} fora da lista`);
  return el;
}

describe("Semana no fuso da loja", () => {
  it("lista: o atendimento das 23:00 de segunda fica na segunda, com a hora de lá", () => {
    render(
      <SemanaEmLista
        atendimentos={[TARDE_DA_NOITE]}
        semanaISO={DOMINGO}
        profissionalId={null}
        fuso={MANAUS}
        onAbrir={() => {}}
      />,
    );
    expect(within(diaNaLista("2026-12-07")).getByText(/23:00 às 23:30/)).toBeInTheDocument();
    expect(within(diaNaLista("2026-12-08")).queryByRole("button")).toBeNull();
  });

  it("lista: o 'hoje' é o da loja, não o de Brasília", () => {
    vi.useFakeTimers({ now: new Date("2026-12-08T03:10:00.000Z") });
    render(
      <SemanaEmLista
        atendimentos={[]}
        semanaISO={DOMINGO}
        profissionalId={null}
        fuso={MANAUS}
        onAbrir={() => {}}
      />,
    );
    expect(diaNaLista("2026-12-07")).toHaveTextContent("hoje");
    expect(diaNaLista("2026-12-08")).not.toHaveTextContent("hoje");
  });

  it("grade: o cartão cai na coluna e na altura do horário de lá", () => {
    render(
      <WeekView
        appointments={[TARDE_DA_NOITE]}
        weekStartISO={DOMINGO}
        shopId="s1"
        fuso={MANAUS}
        startHour={22}
        endHour={24}
        onReload={() => {}}
        onSlotClick={() => {}}
      />,
    );
    // 23:00 fica uma hora (4 quartos de 14 px) abaixo das 22:00
    expect(screen.getByTestId("agenda-semana-appt").style.top).toBe("56px");
    // a célula ocupada não oferece novo agendamento: some o das 23:00 de segunda, e só o dela
    const as23 = screen
      .getAllByRole("button", { name: /^Novo agendamento em .* às 23:00$/ })
      .map((b) => b.getAttribute("aria-label"));
    expect(as23).toHaveLength(6);
    expect(as23.some((nome) => nome?.includes("07"))).toBe(false);
  });

  it("grade: soltar às 09:00 grava 09:00 de Manaus (13:00 UTC)", async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: true }, error: null });
    render(
      <WeekView
        appointments={[TARDE_DA_NOITE]}
        weekStartISO={DOMINGO}
        shopId="s1"
        fuso={MANAUS}
        startHour={8}
        endHour={12}
        onReload={() => {}}
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "soltar a1" }));
    });
    expect(mocks.rpc).toHaveBeenCalledWith(
      "brizu_mover_atendimento",
      expect.objectContaining({ _starts_at: "2026-12-07T13:00:00.000Z" }),
    );
  });

  // sábado, 23:30 em Manaus; em Brasília já é domingo, da semana seguinte
  const VIRADA = new Date("2026-12-06T03:30:00.000Z");

  it("semana de hoje: o fuso que chega depois corrige a semana aberta", () => {
    vi.useFakeTimers({ now: VIRADA });
    const { result, rerender } = renderHook(({ fuso }) => useWeekStart(fuso), {
      initialProps: { fuso: "America/Sao_Paulo" },
    });
    expect(result.current.weekStartISO).toBe("2026-12-06");
    rerender({ fuso: MANAUS });
    expect(result.current.weekStartISO).toBe("2026-11-29");
    expect(result.current.weekStart.toISOString()).toBe("2026-11-29T04:00:00.000Z");
    act(() => result.current.next());
    act(() => result.current.today());
    expect(result.current.weekStartISO).toBe("2026-11-29");
  });

  it("o fuso vai e volta (troca de loja): a semana de hoje acompanha as duas vezes", () => {
    vi.useFakeTimers({ now: VIRADA });
    const { result, rerender } = renderHook(({ fuso }) => useWeekStart(fuso), {
      initialProps: { fuso: "America/Sao_Paulo" },
    });
    rerender({ fuso: MANAUS });
    rerender({ fuso: "America/Sao_Paulo" });
    expect(result.current.weekStartISO).toBe("2026-12-06");
    rerender({ fuso: MANAUS });
    expect(result.current.weekStartISO).toBe("2026-11-29");
  });

  it("semana escolhida à mão não muda quando o fuso chega", () => {
    vi.useFakeTimers({ now: VIRADA });
    const { result, rerender } = renderHook(({ fuso }) => useWeekStart(fuso), {
      initialProps: { fuso: "America/Sao_Paulo" },
    });
    act(() => result.current.irPara("2026-12-23"));
    rerender({ fuso: MANAUS });
    expect(result.current.weekStartISO).toBe("2026-12-20");
    expect(result.current.weekStart.toISOString()).toBe("2026-12-20T04:00:00.000Z");
  });
});
