import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { instanteNaLoja } from "@/lib/shop-clock";

/*
 * Arrastar na Semana com os avisos que só a equipe confirma (decisões E1 e E2,
 * migrações 20261124002320 e 20261124002370): fora do expediente e depois a
 * agenda do Google, um aviso de cada vez, repetindo o MESMO movimento com mais
 * uma confirmação; Voltar não move. O arrastar do dnd-kit vira um botão que
 * chama o onDragEnd de verdade da Semana (soltar o cartão a1 numa célula).
 */

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  sucesso: vi.fn(),
  erro: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { success: mocks.sucesso, error: mocks.erro, info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: unknown) => mocks.rpc(nome, args),
    // expediente cadastrado: o aviso do expediente é o de sempre
    from: () => {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.then = (ok: (v: unknown) => unknown) =>
        Promise.resolve({
          data: [{ closed: false, opens_at: "09:00", closes_at: "18:00" }],
          error: null,
        }).then(ok);
      return q;
    },
  },
}));
vi.mock("@/lib/google/google-calendar.functions", () => ({
  syncAppointmentToGoogle: () => Promise.resolve(),
}));
vi.mock("@dnd-kit/core", () => ({
  DndContext: ({
    children,
    onDragEnd,
  }: {
    children?: ReactNode;
    onDragEnd: (e: { active: { id: string }; over: { id: string } | null }) => void;
  }) => (
    <>
      <button
        type="button"
        onClick={() => onDragEnd({ active: { id: "a1" }, over: { id: "1:4" } })}
      >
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

const { WeekView } = await import("@/components/agenda/week-view");

const DOMINGO = "2026-12-06";
const SEGUNDA = "2026-12-07";
const APPT = {
  id: "a1",
  starts_at: instanteNaLoja(SEGUNDA, "10:00", "America/Sao_Paulo").toISOString(),
  ends_at: instanteNaLoja(SEGUNDA, "10:30", "America/Sao_Paulo").toISOString(),
  status: "confirmed",
  checked_in_at: null,
  price: 50,
  professional_id: "p1",
  service: { name: "Corte" },
  client: { name: "Ana" },
};

// respostas do mover, uma por chamada, na ordem
function moverResponde(...respostas: Array<Record<string, unknown>>) {
  mocks.rpc.mockImplementation(() =>
    Promise.resolve({ data: respostas.shift() ?? { ok: true }, error: null }),
  );
}
const chamadas = () => mocks.rpc.mock.calls.map(([, args]) => args as Record<string, unknown>);

function montar() {
  const onReload = vi.fn();
  render(
    <WeekView
      fuso="America/Sao_Paulo"
      appointments={[APPT]}
      weekStartISO={DOMINGO}
      shopId="s1"
      startHour={8}
      endHour={12}
      onReload={onReload}
    />,
  );
  return onReload;
}

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.sucesso.mockReset();
  mocks.erro.mockReset();
});
afterEach(cleanup);

describe("Semana: arrastar com os avisos da equipe", () => {
  it("fora do expediente e depois o Google: um aviso de cada vez, o MESMO movimento", async () => {
    moverResponde(
      { ok: false, code: "FORA_DO_EXPEDIENTE" },
      { ok: false, code: "CONFLITO_GOOGLE" },
      { ok: true },
    );
    const onReload = montar();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "soltar a1" }));
    });
    await screen.findByText(/Esse horário está fora do expediente do estabelecimento\./);
    // nada mudou ainda: a grade não recarrega enquanto a equipe decide
    expect(onReload).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Mover mesmo assim" }));
    });
    await screen.findByText(/agenda do Google do profissional/);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Mover mesmo assim" }));
    });
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledWith("Reagendado"));
    expect(mocks.rpc.mock.calls.every(([nome]) => nome === "brizu_mover_atendimento")).toBe(true);
    const [primeira, segunda, terceira] = chamadas();
    expect(chamadas()).toHaveLength(3);
    // a célula 1:4 é segunda-feira às 09:00 no relógio da loja
    expect(primeira).toEqual({
      _appointment_id: "a1",
      _professional_id: "p1",
      _starts_at: instanteNaLoja(SEGUNDA, "09:00", "America/Sao_Paulo").toISOString(),
      _confirmar_google: false,
      _confirmar_expediente: false,
      _confirmar_intervalo: false,
      // o que a grade mostrava ao soltar: se outra pessoa já mudou, o banco recusa
      _profissional_visto: "p1",
      _inicio_visto: "2026-12-07T13:00:00.000Z",
    });
    expect(segunda).toEqual({ ...primeira, _confirmar_expediente: true });
    expect(terceira).toEqual({ ...primeira, _confirmar_expediente: true, _confirmar_google: true });
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(mocks.erro).not.toHaveBeenCalled();
  });

  it("sessão de pacote perto de outra: o aviso diz as datas e confirmar repete o MESMO movimento", async () => {
    moverResponde(
      {
        ok: false,
        code: "INTERVALO_SESSOES",
        sessao: "2026-12-05",
        primeira_data: "2026-12-15",
      },
      { ok: true },
    );
    montar();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "soltar a1" }));
    });
    const aviso = await screen.findByText(/Este pacote pede um intervalo entre sessões/);
    expect(aviso.textContent).toContain("05/12/2026");
    expect(aviso.textContent).toContain("15/12/2026");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Mover mesmo assim" }));
    });
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledWith("Reagendado"));
    const [primeira, segunda] = chamadas();
    expect(chamadas()).toHaveLength(2);
    expect(segunda).toEqual({ ...(primeira as object), _confirmar_intervalo: true });
  });

  it("fora do expediente, Voltar: não move e a grade volta ao gravado", async () => {
    moverResponde({ ok: false, code: "FORA_DO_EXPEDIENTE" });
    const onReload = montar();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "soltar a1" }));
    });
    await screen.findByText(/Esse horário está fora do expediente do estabelecimento\./);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(chamadas()).toHaveLength(1);
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(mocks.sucesso).not.toHaveBeenCalled();
    expect(mocks.erro).not.toHaveBeenCalled();
  });

  it("outra recusa (horário ocupado) não pergunta: mostra o erro", async () => {
    moverResponde({ ok: false, code: "HORARIO_OCUPADO" });
    montar();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "soltar a1" }));
    });
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith("Horário em conflito com outro agendamento."),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
