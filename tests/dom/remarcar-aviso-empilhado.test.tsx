import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// O aviso da equipe (Google) é o componente REAL, montado ao lado do diálogo Remarcar, que
// é modal e continua aberto: o aviso tem de abrir por cima e ser alcançável (sem hidden).
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), lista: vi.fn() }));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (n: string, a: unknown) => mocks.rpc(n, a) },
}));
vi.mock("@/lib/availability.functions", () => ({
  getRescheduleAvailability: (a: unknown) => mocks.lista(a),
}));
vi.mock("@/lib/google/google-calendar.functions", () => ({
  syncAppointmentToGoogle: () => Promise.resolve({}),
}));

const { RemarcarAtendimento } = await import("@/components/agenda/remarcar-atendimento");

beforeEach(() => {
  mocks.lista.mockReset().mockResolvedValue({
    slots: [
      {
        starts_at: "2099-01-10T13:00:00.000Z",
        ends_at: "2099-01-10T13:30:00.000Z",
        professional_id: "prof-1",
        professional_name: "Bia",
        label: "10:00",
      },
    ],
  });
  mocks.rpc.mockReset();
});
afterEach(cleanup);

describe("aviso do Google empilhado ao diálogo Remarcar", () => {
  it("abre por cima, é alcançável e, ao confirmar, repete o pedido com o Google confirmado", async () => {
    const aoRemarcar = vi.fn();
    mocks.rpc
      .mockResolvedValueOnce({ data: { ok: false, code: "CONFLITO_GOOGLE" }, error: null })
      .mockResolvedValueOnce({ data: { ok: true }, error: null });
    render(
      <RemarcarAtendimento
        fuso="America/Sao_Paulo"
        appointmentId="ag-1"
        profissionalId="prof-1"
        lojaId="loja-1"
        inicio="2099-01-09T13:00:00.000Z"
        descricao="Ana às 10:00 (Corte)"
        onRemarcado={aoRemarcar}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Remarcar atendimento de Ana/ }));
    const dialogo = await screen.findByRole("dialog", { name: "Remarcar atendimento" });
    fireEvent.click(await within(dialogo).findByRole("button", { name: "10:00" }));
    fireEvent.click(within(dialogo).getByRole("button", { name: "Remarcar para 10:00" }));
    // sem hidden: o aviso é alcançável pela árvore de acessibilidade
    const aviso = await screen.findByRole("alertdialog");
    expect(within(aviso).getByText("Mover mesmo assim?")).toBeTruthy();
    fireEvent.click(within(aviso).getByRole("button", { name: "Mover mesmo assim" }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
    expect(mocks.rpc.mock.calls[1]![1]).toMatchObject({ _confirmar_google: true });
    await waitFor(() => expect(aoRemarcar).toHaveBeenCalledTimes(1));
  });

  it("Voltar no aviso não move nada e o diálogo Remarcar segue aberto", async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: false, code: "CONFLITO_GOOGLE" }, error: null });
    render(
      <RemarcarAtendimento
        fuso="America/Sao_Paulo"
        appointmentId="ag-1"
        profissionalId="prof-1"
        lojaId="loja-1"
        inicio="2099-01-09T13:00:00.000Z"
        descricao="Ana às 10:00 (Corte)"
        onRemarcado={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Remarcar atendimento de Ana/ }));
    const dialogo = await screen.findByRole("dialog", { name: "Remarcar atendimento" });
    fireEvent.click(await within(dialogo).findByRole("button", { name: "10:00" }));
    fireEvent.click(within(dialogo).getByRole("button", { name: "Remarcar para 10:00" }));
    const aviso = await screen.findByRole("alertdialog");
    fireEvent.click(within(aviso).getByRole("button", { name: "Voltar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog", { name: "Remarcar atendimento" })).toBeTruthy();
  });
});
