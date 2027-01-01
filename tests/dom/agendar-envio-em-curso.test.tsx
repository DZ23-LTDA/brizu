import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** TEC-23: a resposta de um envio abandonado não mexe no que a pessoa faz agora. */
const toast = { error: vi.fn(), success: vi.fn(), message: vi.fn() };
vi.mock("@/lib/aviso", () => ({ toast }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: () => Promise.resolve({ data: { session: null } }) } },
}));
vi.mock("@/components/turnstile-widget", () => ({ TurnstileWidget: () => null }));
vi.mock("@/lib/financeiro/pagamento-agendamento", async (original) => ({
  ...(await original<typeof import("@/lib/financeiro/pagamento-agendamento")>()),
  previsaoDaCobranca: () => Promise.resolve({ cobraOnline: false }),
}));

vi.mock("@/lib/loja/politica-publica.functions", () => ({
  lerPoliticaPublica: () => Promise.resolve({ politica: null }),
}));

const { StepClientInfo } = await import("@/components/booking-wizard/StepClientInfo");

let responder: (status: number, corpo: unknown) => Promise<void>;
let derrubar: () => Promise<void>;
const controle = { terminar: vi.fn(), confirmadoForaDaTela: vi.fn() };
const retornos = {
  onBooked: vi.fn(),
  onHorarioOcupado: vi.fn(),
  onEnvio: vi.fn(() => controle),
};
const inicio = new Date("2026-12-20T13:00:00Z");

async function enviar({ lembrar = false } = {}) {
  const tela = render(
    <StepClientInfo
      shop={{ id: "loja-1", slug: "loja", name: "Loja", timezone: "America/Sao_Paulo" } as never}
      service={{ id: "s1", name: "Corte", price: 40, precoEmTexto: "R$ 40,00" } as never}
      professional={{ id: "p1", name: "Ana" } as never}
      slot={{
        start: inicio,
        end: new Date(inicio.getTime() + 1.8e6),
        iso: inicio.toISOString(),
        label: "10:00",
      }}
      authedUser={null}
      {...retornos}
    />,
  );
  fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Cliente A" } });
  fireEvent.change(screen.getByLabelText("Telefone"), { target: { value: "61988887777" } });
  if (lembrar) fireEvent.click(screen.getByLabelText(/lembrar meus dados/i));
  await act(async () => {
    fireEvent.submit(screen.getByLabelText("Nome").closest("form")!);
  });
  await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
  return tela;
}

describe("envio do agendamento em curso", () => {
  beforeEach(() => {
    for (const f of [retornos, toast, controle].flatMap((o) => Object.values(o))) f.mockClear();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise((ok, falhou) => {
            responder = async (status, corpo) => {
              await act(async () =>
                ok({ ok: status < 300, status, json: () => Promise.resolve(corpo) }),
              );
            };
            derrubar = async () => {
              await act(async () => falhou(new TypeError("Failed to fetch")));
            };
          }),
      ),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("campo vazio: o erro fica ligado ao campo, para o leitor de tela ler junto", async () => {
    render(
      <StepClientInfo
        shop={{ id: "loja-1", slug: "loja", name: "Loja", timezone: "America/Sao_Paulo" } as never}
        service={{ id: "s1", name: "Corte", price: 40, precoEmTexto: "R$ 40,00" } as never}
        professional={{ id: "p1", name: "Ana" } as never}
        slot={{ start: inicio, end: inicio, iso: inicio.toISOString(), label: "10:00" }}
        authedUser={null}
        {...retornos}
      />,
    );
    await act(async () => {
      fireEvent.submit(screen.getByLabelText("Nome").closest("form")!);
    });
    for (const rotulo of ["Nome", "Telefone"]) {
      const campo = screen.getByLabelText(rotulo);
      await vi.waitFor(() => expect(campo.getAttribute("aria-invalid")).toBe("true"));
      const erro = document.getElementById(campo.getAttribute("aria-describedby")!);
      expect(erro?.textContent).toBeTruthy();
    }
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("avisa que há envio em curso e anuncia a espera", async () => {
    await enviar();
    expect(retornos.onEnvio).toHaveBeenCalledTimes(1);
    expect(controle.terminar).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("Confirmando agendamento…");
    await responder(409, { code: "BOOKING_CONFLICT" });
    expect(controle.terminar).toHaveBeenCalled();
    expect(retornos.onHorarioOcupado).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Cliente A" }),
    );
  });

  it.each([
    ["conflito", () => responder(409, { code: "BOOKING_CONFLICT" })],
    ["erro do servidor", () => responder(500, null)],
    ["falha de rede", () => derrubar()],
  ])(
    "depois de sair da tela, %s não volta horário, não avisa e não traz dados",
    async (_n, chegar) => {
      const tela = await enviar();
      tela.unmount();
      await chegar();
      expect(retornos.onHorarioOcupado).not.toHaveBeenCalled();
      expect(retornos.onBooked).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    },
  );

  it("depois de sair da tela, o sucesso é avisado sem tomar a tela nem o rascunho novo", async () => {
    const tela = await enviar();
    tela.unmount();
    await responder(201, { ok: true, appointment_id: "ag-1" });
    expect(retornos.onBooked).not.toHaveBeenCalled();
    expect(controle.confirmadoForaDaTela).toHaveBeenCalledTimes(1);
    expect(toast.success.mock.calls[0][0]).toMatch(/^Agendamento confirmado: Corte, /);
  });

  it("sucesso atrasado sem cobrança traz o link para ver, remarcar ou cancelar", async () => {
    const tela = await enviar();
    tela.unmount();
    await responder(201, {
      ok: true,
      appointment_id: "ag-1",
      link_do_horario: "https://brizu.app/horario#t=abc",
    });
    expect(toast.success.mock.calls[0][1]).toMatchObject({ action: { label: "Ver meu horário" } });
  });

  it.each([
    ["checkout", { tipo: "checkout", url: "https://checkout.stripe.com/c/x", pagamentoId: "cs_1" }],
    ["pagamento que não abriu", { tipo: "indisponivel", motivo: "tentar_de_novo" }],
  ])("sucesso atrasado com %s diz que falta pagar e guarda como pagar", async (_n, pagamento) => {
    const tela = await enviar();
    tela.unmount();
    await responder(201, { ok: true, appointment_id: "ag-1", token: "t".repeat(32), pagamento });
    const texto = toast.success.mock.calls[0][0] as string;
    expect(texto).toMatch(/^Horário reservado: Corte, .*Falta o pagamento para confirmar\.$/);
    expect(toast.success.mock.calls[0][1]).toMatchObject({ action: { label: "Pagar" } });
    expect(controle.confirmadoForaDaTela).toHaveBeenCalledWith(
      expect.objectContaining({ texto, url: expect.stringMatching(/checkout|pagamento/) }),
    );
  });

  it("sucesso atrasado não grava os dados pessoais daquele envio", async () => {
    window.localStorage.clear();
    const tela = render(<span />);
    tela.unmount();
    const aberta = await enviar({ lembrar: true });
    aberta.unmount();
    await responder(201, { ok: true, appointment_id: "ag-1" });
    expect(JSON.stringify(window.localStorage)).not.toContain("Cliente A");
  });

  it("na própria tela o sucesso continua indo para a confirmação", async () => {
    await enviar();
    await responder(201, { ok: true, appointment_id: "ag-1" });
    expect(retornos.onBooked).toHaveBeenCalledTimes(1);
    expect(controle.confirmadoForaDaTela).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });
});
