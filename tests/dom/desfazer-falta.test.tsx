import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// "Desfazer falta" (dona/gerência): pede o motivo (obrigatório), manda só id + motivo e
// explica cada recusa do banco. Quem decide é brizu_desfazer_falta (migração 001880).

const mocks = vi.hoisted(() => ({
  desfazer: vi.fn(),
  toastOk: vi.fn(),
  toastErro: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/financeiro/revenue-protection.functions", () => ({
  desfazerFalta: (a: unknown) => mocks.desfazer(a),
}));
vi.mock("sonner", () => ({ toast: { success: mocks.toastOk, error: mocks.toastErro } }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

const { DesfazerFalta } = await import("@/components/agenda/desfazer-falta");
const { mensagemDoDesfazer } = await import("@/lib/desfazer-falta");

beforeEach(() => {
  mocks.desfazer
    .mockReset()
    .mockResolvedValue({ ok: true, ja_desfeita: false, status: "confirmed" });
  mocks.toastOk.mockReset();
  mocks.toastErro.mockReset();
});
afterEach(cleanup);

async function abrir(onDesfeita = vi.fn()) {
  render(<DesfazerFalta appointmentId="ag-1" descricao="Ana às 15:00" onDesfeita={onDesfeita} />);
  fireEvent.click(screen.getByRole("button", { name: "Desfazer falta" }));
  return await screen.findByRole("alertdialog");
}

describe("DesfazerFalta", () => {
  it("sem motivo o botão de confirmar fica desligado e nada vai ao servidor", async () => {
    const dialogo = await abrir();
    const confirmar = within(dialogo).getByRole("button", { name: "Confirmar desfazer falta" });
    expect((confirmar as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialogo).getByLabelText(/Motivo/), { target: { value: "  " } });
    expect((confirmar as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.desfazer).not.toHaveBeenCalled();
  });

  it("com motivo, manda só id e motivo; sucesso avisa, fecha e recarrega", async () => {
    const onDesfeita = vi.fn();
    const dialogo = await abrir(onDesfeita);
    fireEvent.change(within(dialogo).getByLabelText(/Motivo/), {
      target: { value: " cliente estava na loja " },
    });
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Confirmar desfazer falta" }));
    });
    await waitFor(() => expect(mocks.desfazer).toHaveBeenCalledTimes(1));
    expect(mocks.desfazer).toHaveBeenCalledWith({
      data: { appointmentId: "ag-1", motivo: "cliente estava na loja" },
    });
    expect(mocks.toastOk).toHaveBeenCalledWith(expect.stringMatching(/voltou para confirmado/));
    expect(onDesfeita).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("recusa do banco (cobrança em andamento) explica e não fecha", async () => {
    mocks.desfazer.mockResolvedValue({ ok: false, code: "COBRANCA_EM_ANDAMENTO" });
    const onDesfeita = vi.fn();
    const dialogo = await abrir(onDesfeita);
    fireEvent.change(within(dialogo).getByLabelText(/Motivo/), { target: { value: "engano" } });
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Confirmar desfazer falta" }));
    });
    await waitFor(() =>
      expect(mocks.toastErro).toHaveBeenCalledWith(
        expect.stringMatching(/estorno é feito na Stripe/),
      ),
    );
    expect(onDesfeita).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });

  it("erro de rede avisa e não fecha", async () => {
    mocks.desfazer.mockRejectedValue(new Error("rede"));
    const dialogo = await abrir();
    fireEvent.change(within(dialogo).getByLabelText(/Motivo/), { target: { value: "engano" } });
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Confirmar desfazer falta" }));
    });
    await waitFor(() => expect(mocks.toastErro).toHaveBeenCalled());
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });

  it.each([
    [{ ok: false, code: "NAO_ENCONTRADO" }, /Só a dona ou a gerência/],
    [{ ok: false, code: "HORARIO_OCUPADO" }, /Remarque antes de desfazer/],
    [{ ok: false, code: "NAO_ESTA_EM_FALTA" }, /não está mais marcado como falta/],
    [{ ok: false, code: "MOTIVO_OBRIGATORIO" }, /Escreva o motivo/],
    [{ ok: false, code: "SEM_SESSAO" }, /sessão expirou/],
    [{ ok: false, code: "STATUS_ANTERIOR_ENCERRADO" }, /já estava encerrado/],
    [{ ok: false, code: "ORIGEM_DESCONHECIDA" }, /registro antigo/],
    [{ ok: true, ja_desfeita: true }, /já tinha sido desfeita/],
    [{ ok: true, ja_desfeita: false, status: "pending" }, /voltou para pendente/],
  ] as const)("resposta %j → mensagem certa", (resposta, texto) => {
    expect(mensagemDoDesfazer(resposta as never).texto).toMatch(texto);
  });
});
