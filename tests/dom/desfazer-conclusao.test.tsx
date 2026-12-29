import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// "Desfazer conclusão" (1.279): confere antes, lista o que volta, exige motivo e explica cada recusa. Quem decide é o banco.

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), toastOk: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock("sonner", () => ({ toast: { success: mocks.toastOk } }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

const { DesfazerConclusao } = await import("@/components/atendimento/desfazer-conclusao");
const { textoDaRecusa } = await import("@/lib/agenda/desfazer-conclusao");

const TUDO = {
  ok: true,
  receita: true,
  pontos: true,
  material: true,
  pacote: false,
  pesquisa_enviada: false,
};
const responder = (
  ver: unknown,
  desfazer: unknown = { ok: true, ja_desfeita: false, status: "confirmed" },
) =>
  mocks.rpc.mockImplementation(async (nome: string) => ({
    data: nome === "brizu_ver_desfazer_conclusao" ? ver : desfazer,
    error: null,
  }));
const envios = () => mocks.rpc.mock.calls.filter(([nome]) => nome === "brizu_desfazer_conclusao");

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.toastOk.mockReset();
  responder(TUDO);
});
afterEach(cleanup);

async function abrir(onDesfeita = vi.fn()) {
  render(
    <DesfazerConclusao appointmentId="ag-1" descricao="Ana às 15:00" onDesfeita={onDesfeita} />,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Desfazer conclusão" }));
  });
  return within(await screen.findByRole("alertdialog"));
}
async function confirmar(
  dialogo: Awaited<ReturnType<typeof abrir>>,
  motivo = "atendimento errado",
) {
  fireEvent.change(dialogo.getByLabelText(/Motivo/), { target: { value: motivo } });
  await act(async () => {
    fireEvent.click(dialogo.getByRole("button", { name: "Confirmar e desfazer" }));
  });
}

describe("DesfazerConclusao", () => {
  it("lista só o que volta e não envia sem motivo", async () => {
    const dialogo = await abrir();
    expect(dialogo.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "A receita sai do Financeiro.",
      "A comissão por pagar é cancelada.",
      "Os pontos e o cashback saem do saldo do cliente.",
      "O material usado volta ao estoque.",
    ]);
    fireEvent.change(dialogo.getByLabelText(/Motivo/), { target: { value: "  a " } });
    expect(
      (dialogo.getByRole("button", { name: "Confirmar e desfazer" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(envios()).toHaveLength(0);
  });

  it("com motivo, envia uma vez, avisa, fecha e recarrega", async () => {
    const onDesfeita = vi.fn();
    await confirmar(await abrir(onDesfeita), "  atendimento errado ");
    expect(envios()).toEqual([
      ["brizu_desfazer_conclusao", { _appointment_id: "ag-1", _motivo: "atendimento errado" }],
    ]);
    expect(mocks.toastOk).toHaveBeenCalledWith(
      "Conclusão desfeita. O atendimento voltou para confirmado.",
    );
    expect(onDesfeita).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("recusa antes: explica e não oferece o botão nem o motivo", async () => {
    responder({ ok: false, code: "COMANDA_FECHADA", dona: true });
    const dialogo = await abrir();
    expect(dialogo.getByText(/use Devolver na comanda/)).toBeTruthy();
    expect(dialogo.queryByRole("button", { name: "Confirmar e desfazer" })).toBeNull();
    expect(dialogo.queryByLabelText(/Motivo/)).toBeNull();
  });

  it("recusa na hora de confirmar: explica, não fecha e guarda o motivo", async () => {
    responder(TUDO, { ok: false, code: "PONTOS_USADOS", dona: false });
    const onDesfeita = vi.fn();
    const dialogo = await abrir(onDesfeita);
    await confirmar(dialogo);
    expect(dialogo.getByRole("alert").textContent).toBe(
      "O cliente já usou os pontos deste atendimento. Fale com a dona ou a sócia.",
    );
    expect((dialogo.getByLabelText(/Motivo/) as HTMLTextAreaElement).value).toBe(
      "atendimento errado",
    );
    expect(onDesfeita).not.toHaveBeenCalled();
  });

  it("falha ao conferir oferece tentar de novo", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: new Error("rede") });
    const dialogo = await abrir();
    await act(async () => {
      fireEvent.click(dialogo.getByRole("button", { name: /Tentar/ }));
    });
    expect(dialogo.getByLabelText(/Motivo/)).toBeTruthy();
  });

  it("avisa quando a pesquisa já foi enviada", async () => {
    responder({ ...TUDO, pesquisa_enviada: true });
    expect((await abrir()).getByText(/pesquisa de satisfação já foi enviada/)).toBeTruthy();
  });

  it("a gerência não lê nada sobre comissão paga", () => {
    expect(textoDaRecusa({ ok: false, code: "FALE_COM_A_DONA", dona: false })).not.toMatch(
      /comiss/i,
    );
  });
});
