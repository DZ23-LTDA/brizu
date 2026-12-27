import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Área do cliente (/app): cancelar e remarcar (migração 20261124002000).
 *  - remarcar grava por reschedule_appointment_authorized com só o id e o novo
 *    início (a duração é a do agendamento, conferida no banco), nunca pela
 *    reschedule_appointment (só do serviço) nem mandando o fim pela tela;
 *  - o erro do prazo da política vira uma mensagem clara, e o horário ocupado
 *    recarrega a lista;
 *  - cancelar mostra a política (politica_de_cancelamento_do_agendamento)
 *    antes de confirmar.
 */
const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  horarios: vi.fn(),
  pago: vi.fn(),
  erro: vi.fn(),
  sucesso: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: m.rpc } }));
vi.mock("@/lib/availability.functions", () => ({ getRescheduleAvailability: m.horarios }));
vi.mock("@/lib/financeiro/pago-no-cancelamento.functions", () => ({
  pagoDoMeuAgendamento: m.pago,
}));
vi.mock("sonner", () => ({ toast: { error: m.erro, success: m.sucesso } }));

import { AppointmentActions } from "@/components/app/appointment-actions";

const AG = {
  id: "11111111-1111-4111-8111-111111111111",
  starts_at: "2030-05-10T13:00:00.000Z",
  status: "confirmed",
  fuso: "America/Sao_Paulo",
};
const SLOT = {
  starts_at: "2030-05-11T15:00:00.000Z",
  ends_at: "2030-05-11T16:00:00.000Z",
  label: "12:00",
};

beforeEach(() => {
  m.rpc.mockReset();
  m.horarios.mockReset().mockResolvedValue({ slots: [SLOT] });
  m.pago.mockReset().mockResolvedValue({ ok: true, saldoCentavos: 0 });
  m.erro.mockReset();
  m.sucesso.mockReset();
});
afterEach(cleanup);

async function abrirRemarcar(onChanged = vi.fn()) {
  render(<AppointmentActions appointment={AG} onChanged={onChanged} />);
  fireEvent.click(screen.getByTestId("btn-remarcar"));
  await screen.findByText("12:00");
  return onChanged;
}

describe("remarcar pelo app", () => {
  it("grava pela versão do cliente, só com o id e o novo início", async () => {
    m.rpc.mockResolvedValue({ data: [{ ok: true, error: null }], error: null });
    const onChanged = await abrirRemarcar();
    fireEvent.click(screen.getByText("12:00"));
    await waitFor(() => expect(m.sucesso).toHaveBeenCalledWith("Agendamento remarcado."));
    expect(m.rpc).toHaveBeenCalledTimes(1);
    expect(m.rpc).toHaveBeenCalledWith("reschedule_appointment_authorized", {
      _appointment_id: AG.id,
      _starts_at: SLOT.starts_at,
    });
    expect(onChanged).toHaveBeenCalled();
  });

  it("perto demais do horário (prazo da política): mensagem clara, nada muda", async () => {
    m.rpc.mockResolvedValue({
      data: [{ ok: false, error: "reschedule_window_closed" }],
      error: null,
    });
    const onChanged = await abrirRemarcar();
    fireEvent.click(screen.getByText("12:00"));
    await waitFor(() =>
      expect(m.erro).toHaveBeenCalledWith(
        "Está perto demais do horário para remarcar pelo app. Fale com o estabelecimento ou cancele.",
      ),
    );
    expect(onChanged).not.toHaveBeenCalled();
  });

  it.each([
    [
      "shop_read_only",
      "O estabelecimento não está aceitando alterações pelo app agora. Fale com o estabelecimento.",
    ],
    [
      "already_closed",
      "Este agendamento já foi encerrado ou já passou e não pode mais ser alterado.",
    ],
  ])("recusa %s: mensagem clara, nada muda", async (codigo, mensagem) => {
    m.rpc.mockResolvedValue({ data: [{ ok: false, error: codigo }], error: null });
    const onChanged = await abrirRemarcar();
    fireEvent.click(screen.getByText("12:00"));
    await waitFor(() => expect(m.erro).toHaveBeenCalledWith(mensagem));
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("falha de rede: avisa e os horários voltam a ser clicáveis", async () => {
    m.rpc.mockRejectedValue(new Error("offline"));
    const onChanged = await abrirRemarcar();
    fireEvent.click(screen.getByText("12:00"));
    await waitFor(() =>
      expect(m.erro).toHaveBeenCalledWith("Não foi possível concluir. Tente novamente."),
    );
    await waitFor(() =>
      expect((screen.getByText("12:00").closest("button") as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("horário ocupado no meio: avisa e recarrega os horários", async () => {
    m.rpc.mockResolvedValue({ data: [{ ok: false, error: "slot_taken" }], error: null });
    await abrirRemarcar();
    expect(m.horarios).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("12:00"));
    await waitFor(() =>
      expect(m.erro).toHaveBeenCalledWith("Esse horário acabou de ser ocupado. Escolha outro."),
    );
    await waitFor(() => expect(m.horarios).toHaveBeenCalledTimes(2));
  });
});

describe("cancelar pelo app: sem a política carregada, não cancela", () => {
  it.each([
    ["erro da consulta", { data: null, error: { message: "timeout" } }],
    ["resposta vazia", { data: [], error: null }],
  ])("%s: avisa e o botão de confirmar fica travado", async (_n, resposta) => {
    m.rpc.mockImplementation(async (nome: string) =>
      nome === "politica_de_cancelamento_do_agendamento"
        ? resposta
        : { data: [{ ok: true, error: null }], error: null },
    );
    render(<AppointmentActions appointment={AG} onChanged={vi.fn()} />);
    fireEvent.click(screen.getByTestId("btn-cancelar"));
    await screen.findByTestId("erro-politica");
    expect(screen.queryByTestId("aviso-sem-taxa")).toBeNull();
    const botao = screen.getByTestId("btn-confirmar-cancelamento") as HTMLButtonElement;
    expect(botao.disabled).toBe(true);
    fireEvent.click(botao);
    expect(m.rpc).not.toHaveBeenCalledWith("cancel_appointment", expect.anything());
  });

  it("enquanto a política carrega, o botão de confirmar fica travado", async () => {
    let soltar: (v: unknown) => void = () => {};
    m.rpc.mockImplementation(
      (nome: string) =>
        new Promise((ok) => {
          if (nome === "politica_de_cancelamento_do_agendamento") soltar = ok;
          else ok({ data: [{ ok: true, error: null }], error: null });
        }),
    );
    render(<AppointmentActions appointment={AG} onChanged={vi.fn()} />);
    fireEvent.click(screen.getByTestId("btn-cancelar"));
    const botao = (await screen.findByTestId("btn-confirmar-cancelamento")) as HTMLButtonElement;
    expect(botao.disabled).toBe(true);
    fireEvent.click(botao);
    expect(m.rpc).not.toHaveBeenCalledWith("cancel_appointment", expect.anything());
    soltar({
      data: [
        {
          cobra: false,
          percentual: 0,
          valor: 0,
          horas_ate_o_horario: 90,
          janela_gratuita_horas: null,
        },
      ],
      error: null,
    });
    await screen.findByTestId("aviso-sem-taxa");
    await waitFor(() => expect(botao.disabled).toBe(false));
  });
});

describe("cancelar pelo app", () => {
  it("mostra a política da loja antes de confirmar", async () => {
    m.rpc.mockImplementation(async (nome: string) =>
      nome === "politica_de_cancelamento_do_agendamento"
        ? {
            data: [
              {
                cobra: true,
                percentual: 50,
                valor: 40,
                horas_ate_o_horario: 3,
                janela_gratuita_horas: 24,
              },
            ],
            error: null,
          }
        : { data: [{ ok: true, error: null }], error: null },
    );
    render(<AppointmentActions appointment={AG} onChanged={vi.fn()} />);
    fireEvent.click(screen.getByTestId("btn-cancelar"));
    const aviso = await screen.findByTestId("aviso-taxa");
    expect(aviso.textContent).toContain("50%");
    expect(m.rpc).toHaveBeenCalledWith("politica_de_cancelamento_do_agendamento", {
      _appointment_id: AG.id,
    });
  });
});

describe("cancelar pelo app com valor pago online", () => {
  const semTaxa = {
    data: [
      {
        cobra: false,
        percentual: 0,
        valor: 0,
        horas_ate_o_horario: 90,
        janela_gratuita_horas: null,
      },
    ],
    error: null,
  };
  const abrir = () => {
    m.rpc.mockResolvedValue(semTaxa);
    render(<AppointmentActions appointment={AG} onChanged={vi.fn()} />);
    fireEvent.click(screen.getByTestId("btn-cancelar"));
  };
  const botao = () => screen.getByTestId("btn-confirmar-cancelamento") as HTMLButtonElement;

  it("diz o valor e que não volta sozinho, no lugar de 'sem cobrança'", async () => {
    m.pago.mockResolvedValue({ ok: true, saldoCentavos: 1500 });
    abrir();
    const aviso = await screen.findByTestId("aviso-pago-online");
    expect(aviso.textContent).toMatch(/R\$\s15,00 online\. Cancelar não devolve esse valor/);
    expect(screen.queryByTestId("aviso-sem-taxa")).toBeNull();
    expect(botao().disabled).toBe(false);
  });

  it.each([
    ["recusa", () => Promise.resolve({ ok: false })],
    ["falha de rede", () => Promise.reject(new Error("rede"))],
  ])("sem conseguir conferir (%s): avisa e não deixa cancelar", async (_n, resposta) => {
    m.pago.mockImplementation(resposta);
    abrir();
    await screen.findByTestId("erro-pago-online");
    expect(screen.queryByTestId("aviso-sem-taxa")).toBeNull();
    expect(botao().disabled).toBe(true);
  });
});
