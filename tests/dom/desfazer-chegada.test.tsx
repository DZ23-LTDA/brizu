import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// "Desfazer chegada" (dona/gerência; migração 20261124001950): pede o motivo
// (obrigatório), manda só id + motivo e explica cada recusa do banco. Quem decide é
// brizu_desfazer_chegada.

const mocks = vi.hoisted(() => ({
  desfazer: vi.fn(),
  toastOk: vi.fn(),
  toastErro: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/agenda-v2.functions", () => ({
  desfazerChegada: (a: unknown) => mocks.desfazer(a),
}));
vi.mock("sonner", () => ({ toast: { success: mocks.toastOk, error: mocks.toastErro } }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

const { DesfazerChegada } = await import("@/components/agenda/desfazer-chegada");

beforeEach(() => {
  mocks.desfazer.mockReset().mockResolvedValue({ ok: true, ja_desfeita: false });
  mocks.toastOk.mockReset();
  mocks.toastErro.mockReset();
});
afterEach(cleanup);

async function abrir(onDesfeita = vi.fn()) {
  render(<DesfazerChegada appointmentId="ag-1" descricao="Ana às 15:00" onDesfeita={onDesfeita} />);
  fireEvent.click(screen.getByRole("button", { name: "Desfazer chegada" }));
  return await screen.findByRole("alertdialog");
}

describe("DesfazerChegada", () => {
  it("sem motivo o botão de confirmar fica desligado e nada vai ao servidor", async () => {
    const dialogo = await abrir();
    const confirmar = within(dialogo).getByRole("button", { name: "Confirmar desfazer chegada" });
    expect((confirmar as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialogo).getByLabelText(/Motivo/), { target: { value: "  a " } });
    expect((confirmar as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.desfazer).not.toHaveBeenCalled();
  });

  it("com motivo, manda só id e motivo; sucesso avisa, fecha e recarrega", async () => {
    const onDesfeita = vi.fn();
    const dialogo = await abrir(onDesfeita);
    fireEvent.change(within(dialogo).getByLabelText(/Motivo/), {
      target: { value: " marcado no cliente errado " },
    });
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Confirmar desfazer chegada" }));
    });
    await waitFor(() => expect(mocks.desfazer).toHaveBeenCalledTimes(1));
    expect(mocks.desfazer).toHaveBeenCalledWith({
      data: { appointmentId: "ag-1", motivo: "marcado no cliente errado" },
    });
    expect(mocks.toastOk).toHaveBeenCalledWith(expect.stringMatching(/Chegada desfeita/));
    expect(onDesfeita).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("recusa do banco (só a gerência) explica e não fecha", async () => {
    mocks.desfazer.mockResolvedValue({ ok: false, code: "NAO_ENCONTRADO" });
    const onDesfeita = vi.fn();
    const dialogo = await abrir(onDesfeita);
    fireEvent.change(within(dialogo).getByLabelText(/Motivo/), { target: { value: "engano" } });
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Confirmar desfazer chegada" }));
    });
    await waitFor(() =>
      expect(mocks.toastErro).toHaveBeenCalledWith(expect.stringMatching(/dona ou a gerência/)),
    );
    expect(onDesfeita).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });

  it("erro de rede avisa e não fecha", async () => {
    mocks.desfazer.mockRejectedValue(new Error("rede"));
    const dialogo = await abrir();
    fireEvent.change(within(dialogo).getByLabelText(/Motivo/), { target: { value: "engano" } });
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Confirmar desfazer chegada" }));
    });
    await waitFor(() => expect(mocks.toastErro).toHaveBeenCalled());
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });
});
