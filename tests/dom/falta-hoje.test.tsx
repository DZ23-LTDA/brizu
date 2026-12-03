import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Operação de Hoje (aberta também à recepção): marcar falta pede confirmação com a prévia
// e REGISTRA a falta para cobrança. Antes o "Hoje" só trocava o status e a falta marcada
// aqui nunca virava evento cobrável. A prévia é só informativa: o que vai ao servidor da
// cobrança é apenas o id do atendimento.

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  loja: { id: "loja-a" },
  status: vi.fn(),
  registrar: vi.fn(),
  previa: vi.fn(),
  toastErro: vi.fn(),
  toastOk: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.loja, shopId: mocks.loja.id, loading: false }),
}));
vi.mock("sonner", () => ({
  toast: { error: mocks.toastErro, success: mocks.toastOk, info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/consumption.functions", () => ({
  setAppointmentStatusServer: (a: unknown) => mocks.status(a),
}));
vi.mock("@/lib/revenue-protection.functions", () => ({
  recordNoShow: (a: unknown) => mocks.registrar(a),
  previaDaFalta: (a: unknown) => mocks.previa(a),
  faltasSemRegistro: () => Promise.resolve({ ok: true, faltas: [], truncado: false }),
  JANELA_FALTAS_SEM_REGISTRO_DIAS: 60,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        gte: () => q,
        lte: () => q,
        order: () =>
          Promise.resolve({
            data: [
              {
                id: "ag-1",
                starts_at: new Date().toISOString(),
                ends_at: new Date().toISOString(),
                status: "confirmed",
                checked_in_at: null,
                price: 50,
                client: { name: "Ana", phone: "1" },
                professional: { name: "Bia" },
                service: { name: "Corte" },
              },
            ],
            error: null,
          }),
        update: () => q,
      };
      return q;
    },
  },
}));

await import("@/routes/_authenticated/admin/hoje");

beforeEach(() => {
  mocks.status.mockReset().mockResolvedValue({ ok: true, idempotentHit: false });
  mocks.registrar.mockReset().mockResolvedValue({ ok: true, eventId: "evt-1" });
  // a prévia pode dizer QUALQUER valor: ele não pode chegar à cobrança
  mocks.previa.mockReset().mockResolvedValue({
    ok: true,
    percent: 50,
    amount: 25,
    precoDoAtendimento: 50,
    jaRegistrada: false,
  });
  mocks.toastErro.mockReset();
  mocks.toastOk.mockReset();
});
afterEach(cleanup);

async function abrirConfirmacao() {
  const Tela = mocks.componente!;
  render(<Tela />);
  fireEvent.click(await screen.findByRole("button", { name: /marcar falta de ana/i }));
  return await screen.findByRole("alertdialog");
}

describe("Hoje: marcar falta", () => {
  it("o botão de falta tem rótulo e não marca nada com um clique: abre a confirmação com a prévia", async () => {
    const dialogo = await abrirConfirmacao();
    expect(within(dialogo).getByText(/Ana às .*\(Corte\)/)).toBeTruthy();
    expect(
      await within(dialogo).findByText(/Cobrança prevista: R\$\s?25,00 \(50% do atendimento\)/),
    ).toBeTruthy();
    expect(mocks.previa).toHaveBeenCalledWith({
      data: { shopId: "loja-a", appointmentId: "ag-1" },
    });
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.registrar).not.toHaveBeenCalled();
  });

  it("botão de cancelar também tem rótulo (F28)", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(
      await screen.findByRole("button", { name: /cancelar o atendimento de ana/i }),
    ).toBeTruthy();
  });

  it("voltar não grava nada", async () => {
    const dialogo = await abrirConfirmacao();
    fireEvent.click(within(dialogo).getByRole("button", { name: "Voltar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.registrar).not.toHaveBeenCalled();
  });

  it("confirmar grava o status E registra a falta para cobrança, mandando só o id", async () => {
    const dialogo = await abrirConfirmacao();
    await within(dialogo).findByText(/Cobrança prevista/);
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Marcar falta" }));
    });
    await waitFor(() => expect(mocks.registrar).toHaveBeenCalledTimes(1));
    expect(mocks.status).toHaveBeenCalledWith({
      data: { shopId: "loja-a", appointmentId: "ag-1", status: "no_show" },
    });
    // a prévia (R$ 25,00) não vai junto: o valor é decidido no servidor
    expect(mocks.registrar).toHaveBeenCalledWith({ data: { appointmentId: "ag-1" } });
    expect(mocks.toastOk).toHaveBeenCalledWith("Falta marcada e registrada para cobrança.");
  });

  it("mexer na prévia não muda o que vai para a cobrança", async () => {
    mocks.previa.mockResolvedValue({
      ok: true,
      percent: 999,
      amount: 999999,
      precoDoAtendimento: 50,
      jaRegistrada: false,
    });
    const dialogo = await abrirConfirmacao();
    await within(dialogo).findByText(/Cobrança prevista/);
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Marcar falta" }));
    });
    await waitFor(() => expect(mocks.registrar).toHaveBeenCalledTimes(1));
    expect(mocks.registrar.mock.calls[0]![0]).toEqual({ data: { appointmentId: "ag-1" } });
  });

  it("prévia indisponível não impede marcar e diz que o servidor calcula", async () => {
    mocks.previa.mockRejectedValue(new Error("rede"));
    const dialogo = await abrirConfirmacao();
    expect(await within(dialogo).findByText(/calculado pelo servidor/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Marcar falta" }));
    });
    await waitFor(() => expect(mocks.registrar).toHaveBeenCalledTimes(1));
  });

  it("registro falho fica na tela com 'Registrar de novo', que registra de novo", async () => {
    mocks.registrar.mockRejectedValueOnce(new Error("rede")).mockResolvedValueOnce({ ok: true });
    const dialogo = await abrirConfirmacao();
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Marcar falta" }));
    });
    await waitFor(() => expect(mocks.toastErro).toHaveBeenCalled());
    const [titulo, opcoes] = mocks.toastErro.mock.calls.at(-1)!;
    expect(titulo).toMatch(/registro para cobrança falhou/);
    expect(opcoes.duration).toBe(Number.POSITIVE_INFINITY);
    await act(async () => {
      opcoes.action.onClick();
    });
    await waitFor(() => expect(mocks.registrar).toHaveBeenCalledTimes(2));
    expect(mocks.registrar.mock.calls[1]![0]).toEqual({ data: { appointmentId: "ag-1" } });
  });

  it("gravar status que falha (rede) avisa na tela e não registra cobrança", async () => {
    mocks.status.mockRejectedValue(new Error("rede"));
    const dialogo = await abrirConfirmacao();
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Marcar falta" }));
    });
    await waitFor(() =>
      expect(mocks.toastErro).toHaveBeenCalledWith(
        "Não foi possível marcar a falta. Confira a conexão e tente de novo.",
      ),
    );
    expect(mocks.registrar).not.toHaveBeenCalled();
  });

  it("status recusado (já encerrado) não registra cobrança", async () => {
    mocks.status.mockResolvedValue({ ok: false, code: "INVALID_STATE" });
    const dialogo = await abrirConfirmacao();
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Marcar falta" }));
    });
    await waitFor(() => expect(mocks.toastErro).toHaveBeenCalled());
    expect(mocks.registrar).not.toHaveBeenCalled();
  });
});
