import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Jornada de quem agenda, último passo:
 * - telefone de uma ficha com conta: aviso FIXO, com foco e a saída "Entrar e continuar";
 * - rede que cai: a chave de repetição sobrevive à página recarregada (sem dado pessoal) e a
 *   repetição com a mesma chave é o que devolve a reserva já criada;
 * - rede pendurada: aviso com "Tentar de novo" em vez de botão preso.
 */
// relógio REAL, guardado antes de os casos instalarem o relógio falso
const esperaReal = globalThis.setTimeout.bind(globalThis);
const toast = { error: vi.fn(), success: vi.fn(), message: vi.fn() };
const mocks = vi.hoisted(() => ({
  getSession: vi.fn(() => Promise.resolve({ data: { session: null } })),
  signOut: vi.fn(() => Promise.resolve({ error: null })),
}));
vi.mock("@/lib/aviso", () => ({ toast }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: mocks.getSession,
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
      service={{ id: "s1", name: "Corte", price: 40, precoEmTexto: "R$ 40,00" } as never}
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

/**
 * O relógio de 30 s do envio só começa quando a requisição sai, e antes disso o envio espera o
 * resumo SHA-256 do pedido (assíncrono de verdade, fora do relógio falso). Avançar o relógio
 * antes de o fetch ser chamado deixa o limite para depois do avanço: sob carga o aviso nunca vem.
 */
async function passarDoLimiteDoEnvio() {
  // espera um fato (o fetch saiu), não um prazo: o limite é folgado para não virar outra corrida
  await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1), { timeout: 10_000 });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(31_000);
  });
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
    // o foco é posto por um efeito, depois de o aviso entrar no DOM: espera o fato, não o elemento
    await vi.waitFor(() => expect(document.activeElement).toBe(aviso), { timeout: 10_000 });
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
    await screen.findByTestId("aviso-sem-resposta", {}, { timeout: 5000 });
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
    await screen.findByTestId("aviso-sem-resposta", {}, { timeout: 5000 });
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

  it("sair da conta que falhou: mostra o erro e não navega para o login", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => resposta(409, { ok: false, code: "PHONE_HAS_ACCOUNT" })),
    );
    mocks.signOut.mockResolvedValueOnce({ error: { message: "sem rede" } } as never);
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    tela({ id: "u1", email: "ana@exemplo.com.br" });
    await enviar();
    await screen.findByTestId("aviso-telefone-com-conta");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sair e entrar em outra conta" }));
    });
    expect(await screen.findByTestId("erro-ao-sair")).toBeTruthy();
    expect(assign).not.toHaveBeenCalled();
  });

  it("sair da conta que deu certo: vai ao login com a volta ao agendamento", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => resposta(409, { ok: false, code: "PHONE_HAS_ACCOUNT" })),
    );
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    tela({ id: "u1", email: "ana@exemplo.com.br" });
    await enviar();
    await screen.findByTestId("aviso-telefone-com-conta");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sair e entrar em outra conta" }));
    });
    await vi.waitFor(() =>
      expect(assign).toHaveBeenCalledWith("/login?redirect=%2Fagendar%2Floja"),
    );
  });

  it("o sucesso tardio de um envio abandonado não apaga a chave do envio mais novo", async () => {
    const resolvers: Array<(r: unknown) => void> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise((ok) => resolvers.push(ok))),
    );
    tela();
    await enviar(); // A: chave K1
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Cliente B" } });
    await act(async () => {
      fireEvent.submit(screen.getByLabelText("Nome").closest("form")!);
    });
    await vi.waitFor(() => expect(resolvers).toHaveLength(2)); // B: chave K2
    const guardada = window.sessionStorage.getItem("brizu:tentativa-de-agendamento:loja-1");
    expect(guardada).toContain(chaveDaChamada(1));
    // a resposta de A chega depois: reserva criada, mas A já não é a tela atual
    await act(async () => {
      resolvers[0]!({
        ok: true,
        status: 201,
        json: () => Promise.resolve({ ok: true, appointment_id: "ag-A", token: null }),
      });
    });
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(window.sessionStorage.getItem("brizu:tentativa-de-agendamento:loja-1")).toBe(guardada);
  });

  it("dois envios sobrepostos esperando a sessão: cada um sai com a PRÓPRIA chave", async () => {
    const sessoes: Array<(v: unknown) => void> = [];
    mocks.getSession.mockImplementation(
      () => new Promise((ok) => sessoes.push(() => ok({ data: { session: null } }))),
    );
    const f = vi.fn((_url: string, _init: { body: string }) =>
      resposta(200, { ok: true, appointment_id: "ag-1", token: null }),
    );
    vi.stubGlobal("fetch", f);
    try {
      tela({ id: "u1", email: "ana@exemplo.com.br" });
      fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Cliente A" } });
      fireEvent.change(screen.getByLabelText("Telefone"), { target: { value: "61988887777" } });
      await act(async () => {
        fireEvent.submit(screen.getByLabelText("Nome").closest("form")!);
      });
      await vi.waitFor(() => expect(sessoes).toHaveLength(1));
      fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Cliente B" } });
      await act(async () => {
        fireEvent.submit(screen.getByLabelText("Nome").closest("form")!);
      });
      await vi.waitFor(() => expect(sessoes).toHaveLength(2));
      await act(async () => {
        sessoes[0]!(null);
        sessoes[1]!(null);
      });
      await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(2));
      const chaves = [chaveDaChamada(0), chaveDaChamada(1)];
      expect(chaves[0]).not.toBe(chaves[1]);
      const nomes = [0, 1].map(
        (n) =>
          (
            JSON.parse(f.mock.calls[n]![1].body) as {
              guest: { name: string };
            }
          ).guest.name,
      );
      expect(nomes).toEqual(["Cliente A", "Cliente B"]);
    } finally {
      mocks.getSession.mockImplementation(() => Promise.resolve({ data: { session: null } }));
    }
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
    await screen.findByTestId("aviso-sem-resposta", {}, { timeout: 5000 });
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
    await passarDoLimiteDoEnvio();
    const aviso = await screen.findByTestId("aviso-sem-resposta", {}, { timeout: 5000 });
    expect(aviso.textContent).toMatch(/pode ter sido feito/);
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  }, 20_000);

  it("limite estourado ao LER a resposta também oferece Tentar de novo", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: { signal: AbortSignal }) =>
          // a resposta chega DEPOIS de o limite ser alcançado pelo teste: a leitura do corpo começa
          // com o signal já abortado (a ordem que derrubava o caso quando o ouvinte era tardio)
          new Promise((ok) => {
            esperaReal(
              () =>
                ok({
                  ok: true,
                  status: 201,
                  // como o corpo de um fetch real: se o limite já estourou, a leitura falha na hora
                  json: () =>
                    new Promise((_r, falhou) => {
                      const abortado = () =>
                        falhou(Object.assign(new Error("abortado"), { name: "AbortError" }));
                      if (init.signal.aborted) abortado();
                      else init.signal.addEventListener("abort", abortado);
                    }),
                }),
              300,
            );
          }),
      ),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    tela();
    await enviar();
    await passarDoLimiteDoEnvio();
    await screen.findByTestId("aviso-sem-resposta", {}, { timeout: 5000 });
    expect(toast.error).not.toHaveBeenCalled();
  }, 20_000);

  it("nome e telefone com preenchimento automático e teclado de telefone", () => {
    vi.stubGlobal("fetch", vi.fn());
    tela();
    expect(screen.getByLabelText("Nome").getAttribute("autocomplete")).toBe("name");
    const tel = screen.getByLabelText("Telefone");
    expect(tel.getAttribute("autocomplete")).toBe("tel");
    expect(tel.getAttribute("inputmode")).toBe("tel");
  });
});
