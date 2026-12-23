import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Jornada de quem agenda, último passo:
 * - telefone de uma ficha com conta: aviso FIXO, com foco e a saída "Entrar e continuar";
 * - rede que cai: a chave de repetição sobrevive à página recarregada (sem dado pessoal) e a
 *   repetição com a mesma chave é o que devolve a reserva já criada;
 * - rede pendurada: aviso com "Tentar de novo" em vez de botão preso.
 */
const toast = { error: vi.fn(), success: vi.fn(), message: vi.fn() };
const mocks = vi.hoisted(() => ({ signOut: vi.fn(() => Promise.resolve({ error: null })) }));
vi.mock("@/lib/aviso", () => ({ toast }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: () => Promise.resolve({ data: { session: null } }),
      signOut: mocks.signOut,
    },
  },
}));
vi.mock("@/components/turnstile-widget", () => ({ TurnstileWidget: () => null }));
vi.mock("@/lib/financeiro/pagamento-agendamento", async (original) => ({
  ...(await original<typeof import("@/lib/financeiro/pagamento-agendamento")>()),
  previsaoDaCobranca: () => Promise.resolve({ cobraOnline: false }),
}));

const { StepClientInfo } = await import("@/components/booking-wizard/StepClientInfo");

const retornos = {
  onBooked: vi.fn(),
  onHorarioOcupado: vi.fn(),
  onEnvio: vi.fn(() => ({ terminar: vi.fn(), confirmadoForaDaTela: vi.fn() })),
};
const inicio = new Date("2026-12-20T13:00:00Z");

function tela(authedUser: { id: string; email: string | null } | null = null) {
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
      authedUser={authedUser}
      {...retornos}
    />,
  );
}

async function enviar() {
  fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Cliente A" } });
  fireEvent.change(screen.getByLabelText("Telefone"), { target: { value: "61988887777" } });
  await act(async () => {
    fireEvent.submit(screen.getByLabelText("Nome").closest("form")!);
  });
}

function chaveDaChamada(n: number): string {
  const init = vi.mocked(globalThis.fetch).mock.calls[n]![1] as {
    headers: Record<string, string>;
  };
  return init.headers["Idempotency-Key"]!;
}

const resposta = (status: number, corpo: unknown) =>
  Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(corpo) });

describe("último passo do agendamento", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    for (const f of [retornos, toast].flatMap((o) => Object.values(o))) f.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("telefone com conta: aviso fixo, com foco, e o caminho para entrar e voltar", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => resposta(409, { ok: false, code: "PHONE_HAS_ACCOUNT" })),
    );
    tela();
    await enviar();
    const aviso = await screen.findByTestId("aviso-telefone-com-conta");
    expect(aviso.getAttribute("role")).toBe("alert");
    expect(document.activeElement).toBe(aviso);
    const entrar = screen.getByRole("link", { name: "Entrar e continuar" });
    expect(entrar.getAttribute("href")).toBe("/login?redirect=%2Fagendar%2Floja");
    // aviso fixo: nada de toast passageiro
    expect(toast.error).not.toHaveBeenCalled();
    // o texto não confirma a existência de uma conta para quem não provou ser o dono do número
    expect(aviso.textContent).not.toMatch(/já tem cadastro|cliente d/i);
    // a regra do produto não deixa agendar como visitante com este telefone
    expect(screen.queryByText(/visitante|sem conta/i)).toBeNull();
  });

  it("trocar o telefone limpa o aviso do número anterior", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => resposta(409, { ok: false, code: "PHONE_HAS_ACCOUNT" })),
    );
    tela();
    await enviar();
    await screen.findByTestId("aviso-telefone-com-conta");
    fireEvent.change(screen.getByLabelText("Telefone"), { target: { value: "61977776666" } });
    expect(screen.queryByTestId("aviso-telefone-com-conta")).toBeNull();
  });

  it("recusa definitiva por telefone com conta: a chave guardada é descartada", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => resposta(409, { ok: false, code: "PHONE_HAS_ACCOUNT" })),
    );
    tela();
    await enviar();
    await screen.findByTestId("aviso-telefone-com-conta");
    expect(window.sessionStorage.getItem("brizu:tentativa-de-agendamento:loja-1")).toBeNull();
  });

  it("logado na conta errada: o aviso manda entrar na conta certa", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => resposta(409, { ok: false, code: "PHONE_HAS_ACCOUNT" })),
    );
    tela({ id: "u1", email: "ana@exemplo.com.br" });
    await enviar();
    const aviso = await screen.findByTestId("aviso-telefone-com-conta");
    expect(aviso.textContent).toMatch(/conta certa/);
    // quem já está logado precisa sair antes: o /login o mandaria de volta com a mesma conta
    expect(screen.queryByRole("link", { name: "Entrar e continuar" })).toBeNull();
    expect(screen.getByRole("button", { name: "Sair e entrar em outra conta" })).toBeTruthy();
  });

  it("a chave de repetição sobrevive a recarregar a página e não guarda dado pessoal", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    const primeira = tela();
    await enviar();
    await screen.findByTestId("aviso-sem-resposta");
    const chave = chaveDaChamada(0);
    const guardado = window.sessionStorage.getItem("brizu:tentativa-de-agendamento:loja-1") ?? "";
    expect(guardado).toContain(chave);
    expect(guardado).not.toMatch(/Cliente A|61988887777|988887777/);

    // recarregar: a tela monta de novo, sem nada na memória
    primeira.unmount();
    tela();
    await enviar();
    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
    expect(chaveDaChamada(1)).toBe(chave);
  });

  it("Tentar de novo reenvia o pedido anterior, mesmo se a pessoa mexeu nos campos", async () => {
    const f = vi
      .fn()
      .mockImplementationOnce(() => Promise.reject(new TypeError("Failed to fetch")))
      .mockImplementation(() => resposta(200, { ok: true, appointment_id: "ag-1", token: null }));
    vi.stubGlobal("fetch", f);
    tela();
    await enviar();
    await screen.findByTestId("aviso-sem-resposta");
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Outro Nome" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    });
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(2));
    expect(chaveDaChamada(1)).toBe(chaveDaChamada(0));
    const corpo = JSON.parse((f.mock.calls[1]![1] as { body: string }).body) as {
      guest: { name: string };
    };
    expect(corpo.guest.name).toBe("Cliente A");
  });

  it("erro de código antes de a requisição sair não vira 'sem resposta do servidor'", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const original = crypto.randomUUID;
    crypto.randomUUID = () => {
      throw new TypeError("randomUUID indisponível");
    };
    try {
      tela();
      await enviar();
      await vi.waitFor(() => expect(toast.error).toHaveBeenCalled());
      expect(screen.queryByTestId("aviso-sem-resposta")).toBeNull();
      expect(globalThis.fetch).not.toHaveBeenCalled();
    } finally {
      crypto.randomUUID = original;
    }
  });

  it("logado na conta errada: o botão sai da conta antes de ir ao login", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => resposta(409, { ok: false, code: "PHONE_HAS_ACCOUNT" })),
    );
    tela({ id: "u1", email: "ana@exemplo.com.br" });
    await enviar();
    await screen.findByTestId("aviso-telefone-com-conta");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sair e entrar em outra conta" }));
    });
    expect(mocks.signOut).toHaveBeenCalled();
  });

  it("SHA-256 indisponível ou quebrado: agendar segue, só sem a chave guardada", async () => {
    const f = vi.fn(() => resposta(200, { ok: true, appointment_id: "ag-1", token: null }));
    vi.stubGlobal("fetch", f);
    const digest = vi.spyOn(crypto.subtle, "digest").mockRejectedValue(new Error("sem SHA-256"));
    try {
      tela();
      await enviar();
      await vi.waitFor(() => expect(retornos.onBooked).toHaveBeenCalled());
      expect(f).toHaveBeenCalledTimes(1);
    } finally {
      digest.mockRestore();
    }
  });

  it("a tentativa pendente de uma loja não é apagada ao agendar em outra", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    tela();
    await enviar();
    await screen.findByTestId("aviso-sem-resposta");
    expect(window.sessionStorage.getItem("brizu:tentativa-de-agendamento:loja-1")).not.toBeNull();
    expect(window.sessionStorage.getItem("brizu:tentativa-de-agendamento:loja-2")).toBeNull();
  });

  it("agendou: a chave é descartada (pedido igual depois é outro agendamento)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => resposta(200, { ok: true, appointment_id: "ag-1", token: null })),
    );
    tela();
    await enviar();
    await vi.waitFor(() => expect(retornos.onBooked).toHaveBeenCalled());
    expect(window.sessionStorage.getItem("brizu:tentativa-de-agendamento:loja-1")).toBeNull();
  });

  it("rede pendurada: passado o limite, aviso com Tentar de novo (o botão não fica preso)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: { signal: AbortSignal }) =>
          new Promise((_ok, falhou) => {
            init.signal.addEventListener("abort", () =>
              falhou(Object.assign(new Error("abortado"), { name: "AbortError" })),
            );
          }),
      ),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    tela();
    await enviar();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    const aviso = await screen.findByTestId("aviso-sem-resposta");
    expect(aviso.textContent).toMatch(/pode ter sido feito/);
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });

  it("limite estourado ao LER a resposta também oferece Tentar de novo", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: { signal: AbortSignal }) =>
          new Promise((ok) => {
            ok({
              ok: true,
              status: 201,
              json: () =>
                new Promise((_r, falhou) => {
                  init.signal.addEventListener("abort", () =>
                    falhou(Object.assign(new Error("abortado"), { name: "AbortError" })),
                  );
                }),
            });
          }),
      ),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    tela();
    await enviar();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    await screen.findByTestId("aviso-sem-resposta");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("nome e telefone com preenchimento automático e teclado de telefone", () => {
    vi.stubGlobal("fetch", vi.fn());
    tela();
    expect(screen.getByLabelText("Nome").getAttribute("autocomplete")).toBe("name");
    const tel = screen.getByLabelText("Telefone");
    expect(tel.getAttribute("autocomplete")).toBe("tel");
    expect(tel.getAttribute("inputmode")).toBe("tel");
  });
});
