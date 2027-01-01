import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * D1 (R61): depois do horário do Pedro, "Fazer novo agendamento" mantém o contato e o
 * estabelecimento e pergunta para quem é. O contato volta preenchido; "Para mim" e
 * "Para outra pessoa" vêm sem escolha, e enviar sem escolher pede a resposta. Nada vai
 * para o endereço nem fica guardado no aparelho.
 */
const toast = { error: vi.fn(), success: vi.fn(), message: vi.fn() };
vi.mock("@/lib/aviso", () => ({ toast }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: () => Promise.resolve({ data: { session: null } }),
      signOut: () => Promise.resolve({ error: null }),
    },
  },
}));
vi.mock("@/components/turnstile-widget", () => ({ TurnstileWidget: () => null }));
vi.mock("@/lib/financeiro/pagamento-agendamento", async (original) => ({
  ...(await original<typeof import("@/lib/financeiro/pagamento-agendamento")>()),
  previsaoDaCobranca: () => Promise.resolve({ cobraOnline: false }),
}));

const { StepClientInfo } = await import("@/components/booking-wizard/StepClientInfo");
const { MENSAGEM_PARA_QUEM } = await import("@/lib/comum/validation");
const { dadosDoNovoAgendamento } = await import("@/components/booking-wizard/contato-da-reserva");

const retornos = {
  onBooked: vi.fn(),
  onHorarioOcupado: vi.fn(),
  onEnvio: vi.fn(() => ({ terminar: vi.fn(), confirmadoForaDaTela: vi.fn() })),
};
const inicio = new Date("2026-12-20T13:00:00Z");

function tela(dadosIniciais?: Parameters<typeof StepClientInfo>[0]["dadosIniciais"]) {
  return render(
    <StepClientInfo
      shop={{ id: "loja-1", slug: "loja", name: "Loja", timezone: "America/Sao_Paulo" } as never}
      service={{ id: "s1", name: "Corte", price: 40 } as never}
      professional={{ id: "p1", name: "Ana" } as never}
      slot={{
        start: inicio,
        end: new Date(inicio.getTime() + 1.8e6),
        iso: inicio.toISOString(),
        label: "10:00",
      }}
      authedUser={null}
      dadosIniciais={dadosIniciais}
      {...retornos}
    />,
  );
}

const CONTATO = { name: "Ana Souza", phone: "61988887777", email: "" };
const radio = (rotulo: string) => screen.getByLabelText(rotulo) as HTMLInputElement;
const enviar = () =>
  act(async () => {
    fireEvent.submit(screen.getByLabelText(/nome/i, { selector: "#name" }).closest("form")!);
  });

describe("D1: novo agendamento depois de uma reserva", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    for (const f of [retornos, toast].flatMap((o) => Object.values(o))) f.mockClear();
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          status: 201,
          json: () =>
            Promise.resolve({
              ok: true,
              appointment_id: "ag-2",
              token: null,
              pagamento: null,
              link_do_horario: null,
            }),
        }),
      ),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("a reserva entrega o contato a quem controla a página", async () => {
    tela();
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Ana Souza" } });
    fireEvent.change(screen.getByLabelText("Telefone"), { target: { value: "61988887777" } });
    await enviar();
    await vi.waitFor(() => expect(retornos.onBooked).toHaveBeenCalledTimes(1));
    expect(retornos.onBooked.mock.calls[0]![1]).toMatchObject({
      name: "Ana Souza",
      phone: expect.stringContaining("8888"),
    });
  });

  it("o contato volta preenchido e nenhuma das duas opções vem marcada", () => {
    tela({ ...CONTATO, perguntarParaQuem: true });
    expect((screen.getByLabelText("Nome") as HTMLInputElement).value).toBe("Ana Souza");
    expect((screen.getByLabelText("Telefone") as HTMLInputElement).value).toContain("8888");
    expect(radio("Para mim").checked).toBe(false);
    expect(radio("Para outra pessoa").checked).toBe(false);
  });

  it("enviar sem escolher pede para quem é, e nada sai", async () => {
    tela({ ...CONTATO, perguntarParaQuem: true });
    await enviar();
    expect(await screen.findByRole("alert")).toHaveTextContent(MENSAGEM_PARA_QUEM);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(retornos.onBooked).not.toHaveBeenCalled();
  });

  it("escolhida a opção, o aviso some e a reserva sai", async () => {
    tela({ ...CONTATO, perguntarParaQuem: true });
    await enviar();
    await screen.findByRole("alert");
    fireEvent.click(radio("Para mim"));
    expect(screen.queryByText(MENSAGEM_PARA_QUEM)).toBeNull();
    await enviar();
    await vi.waitFor(() => expect(retornos.onBooked).toHaveBeenCalledTimes(1));
  });

  it("fora do novo agendamento, o padrão continua 'Para mim'", () => {
    tela({ ...CONTATO });
    expect(radio("Para mim").checked).toBe(true);
  });

  it("o foco vai para a escolha de 'para quem' quando falta responder", async () => {
    tela({ ...CONTATO, perguntarParaQuem: true });
    await enviar();
    await screen.findByRole("alert");
    expect(document.activeElement).toBe(radio("Para mim"));
  });

  describe("quem recebe o contato guardado", () => {
    const guardado = { contato: CONTATO, lojaId: "loja-1", usuarioId: null };
    const agora = { novoDepoisDaReserva: true, lojaId: "loja-1", usuarioId: null };
    it("mesma loja, mesma pessoa, depois do botão: volta com a pergunta", () => {
      expect(dadosDoNovoAgendamento(guardado, agora)).toEqual({
        ...CONTATO,
        perguntarParaQuem: true,
      });
    });
    it.each([
      ["sem o botão", { ...agora, novoDepoisDaReserva: false }],
      ["outro estabelecimento", { ...agora, lojaId: "loja-2" }],
      ["outra conta entrou", { ...agora, usuarioId: "conta-b" }],
    ])("%s: nada do contato", (_caso, agoraAqui) => {
      expect(dadosDoNovoAgendamento(guardado, agoraAqui)).toBeNull();
    });
    it("a conta saiu (visitante agora): nada do contato da conta", () => {
      expect(dadosDoNovoAgendamento({ ...guardado, usuarioId: "conta-a" }, agora)).toBeNull();
    });
  });

  it("nada do contato vai para o aparelho nem para o endereço", () => {
    tela({ ...CONTATO, perguntarParaQuem: true });
    const guardado = JSON.stringify({ ...window.localStorage, ...window.sessionStorage });
    expect(guardado).not.toContain("8888");
    expect(guardado).not.toContain("Ana Souza");
    expect(window.location.href).not.toContain("8888");
    expect(document.cookie).not.toContain("8888");
  });
});
