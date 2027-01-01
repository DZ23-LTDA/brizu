/**
 * Observação do cliente (003405): o campo do passo dos dados, o aviso quando não
 * salva e o que a equipe vê no horário.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * R61, fatia 2: no passo dos dados, "Para mim" ou "Para outra pessoa".
 * - para mim (o padrão): nada muda no pedido;
 * - para outra pessoa: o nome de quem será atendido é obrigatório, na regra do
 *   banco, vai normalizado ao servidor e aparece na confirmação; com o nome
 *   preenchido, a confirmação do responsável é obrigatória e a versão do texto
 *   vai junto;
 * - horário ocupado: a escolha e o nome voltam com a pessoa à etapa do horário.
 */
const toast = { error: vi.fn(), success: vi.fn(), message: vi.fn(), warning: vi.fn() };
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
const { ObservacaoDoCliente } = await import("@/components/agenda/observacao-do-cliente");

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

const resposta = (status: number, corpo: unknown) =>
  Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(corpo) });

function corpoEnviado(): Record<string, unknown> {
  // a ÚLTIMA chamada: a deste envio, mesmo que outra tenha ficado registrada antes
  const calls = vi.mocked(globalThis.fetch).mock.calls;
  const init = calls[calls.length - 1]![1] as { body: string };
  return JSON.parse(init.body) as Record<string, unknown>;
}

async function enviar(nomeDoCampo: "Nome" | "Seu nome") {
  const antes = vi.mocked(globalThis.fetch).mock.calls.length;
  fireEvent.change(screen.getByLabelText(nomeDoCampo), { target: { value: "João Silva" } });
  fireEvent.change(screen.getByLabelText("Telefone"), { target: { value: "61988887777" } });
  await act(async () => {
    fireEvent.submit(screen.getByLabelText(nomeDoCampo).closest("form")!);
  });
  // sob carga do CI o POST pode cair num tick depois do act; espera a chamada DESTE
  // envio (uma a mais que antes), sem depender de chamadas anteriores nem mascará-las
  await waitFor(
    () => expect(vi.mocked(globalThis.fetch).mock.calls.length).toBeGreaterThan(antes),
    {
      timeout: 2000,
    },
  );
  // exatamente UM POST por envio: um submit que dispara dois (bug) é pego aqui
  expect(vi.mocked(globalThis.fetch).mock.calls.length).toBe(antes + 1);
}

const criado = { ok: true, appointment_id: "ag-1", token: null, pagamento: null };

describe("observação do cliente", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    for (const f of [retornos, toast].flatMap((o) => Object.values(o))) f.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("vai no pedido quando escrita, sem espaços sobrando; não escrita, não vai", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => resposta(201, criado)),
    );
    tela();
    fireEvent.change(screen.getByLabelText("Observação para o atendimento (opcional)"), {
      target: { value: "  prefiro tesoura  " },
    });
    await enviar("Nome");
    expect(corpoEnviado().observacao).toBe("prefiro tesoura");
    expect(toast.warning).not.toHaveBeenCalled();
    cleanup();
    vi.mocked(globalThis.fetch).mockClear();
    window.sessionStorage.clear();
    tela();
    await enviar("Nome");
    expect(corpoEnviado()).not.toHaveProperty("observacao");
  });

  it("sem confirmação: diz que o horário está marcado e pede para conferir com a equipe", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => resposta(201, { ...criado, observacao_sem_confirmacao: true })),
    );
    tela();
    await enviar("Nome");
    expect(toast.warning).toHaveBeenCalledWith(
      "Seu horário está marcado. Não conseguimos confirmar se a observação foi salva. Confira com a equipe no atendimento.",
      expect.anything(),
    );
    expect(retornos.onBooked).toHaveBeenCalled();
  });

  it("no horário: mostra o texto, avisa a falha de leitura e some sem texto", () => {
    const { rerender, container } = render(<ObservacaoDoCliente texto="alergia a látex" />);
    expect(container.textContent).toBe("Observação do cliente: alergia a látex");
    rerender(<ObservacaoDoCliente falhou />);
    expect(screen.getByRole("status").textContent).toBe(
      "Não foi possível carregar a observação do cliente.",
    );
    rerender(<ObservacaoDoCliente />);
    expect(container.textContent).toBe("");
  });
});
