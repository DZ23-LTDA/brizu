import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Falta marcada cujo registro para cobrança falhou e a página recarregou: o toast em
// memória sumiu. O aviso persistente pergunta ao servidor (varredura da LOJA, não da grade)
// e mantém "Registrar para cobrança" na tela até resolver.

const mocks = vi.hoisted(() => ({
  ler: vi.fn(),
  registrar: vi.fn(),
  toastOk: vi.fn(),
  toastErro: vi.fn(),
  toastInfo: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({
  // identidade nova a cada render, de propósito (não pode virar laço de leituras)
  useServerFn: (fn: (a: unknown) => unknown) => (a: unknown) => fn(a),
}));
vi.mock("@/lib/financeiro/revenue-protection.functions", () => ({
  JANELA_FALTAS_SEM_REGISTRO_DIAS: 60,
  faltasSemRegistro: (a: unknown) => mocks.ler(a),
  recordNoShow: (a: unknown) => mocks.registrar(a),
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.toastOk, error: mocks.toastErro, info: mocks.toastInfo },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

const { FaltasSemRegistro } = await import("@/components/agenda/faltas-sem-registro");

const quando = new Date();
quando.setHours(15, 0, 0, 0);
const falta = (id: string, cliente: string) => ({
  id,
  starts_at: quando.toISOString(),
  cliente,
});
const resposta = (faltas: ReturnType<typeof falta>[], truncado = false) => ({
  ok: true,
  faltas,
  truncado,
});

beforeEach(() => {
  mocks.ler.mockReset().mockResolvedValue(resposta([falta("ag-1", "Ana"), falta("ag-3", "Cris")]));
  mocks.registrar.mockReset().mockResolvedValue({ ok: true, eventId: "evt-1" });
  mocks.toastOk.mockReset();
  mocks.toastErro.mockReset();
  mocks.toastInfo.mockReset();
});
afterEach(cleanup);

/** Abre a lista compacta: o botão "Ver faltas" é a única ação antes de a lista aparecer. */
async function verFaltas() {
  const botao = await screen.findByRole("button", { name: "Ver faltas" });
  await act(async () => {
    fireEvent.click(botao);
  });
}

describe("FaltasSemRegistro (aviso persistente, varredura da loja)", () => {
  it("consulta a LOJA e mostra uma linha compacta com a contagem; a lista abre com Ver faltas", async () => {
    render(<FaltasSemRegistro shopId="loja-a" />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(/2 faltas marcadas estão sem registro/)).toBeTruthy();
    expect(mocks.ler).toHaveBeenCalledWith({ data: { shopId: "loja-a" } });
    // compacto: nenhuma falta listada antes de abrir
    expect(screen.queryByRole("button", { name: /falta de Ana/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Ver faltas" }).getAttribute("aria-expanded")).toBe(
      "false",
    );
    await verFaltas();
    expect(screen.getByRole("button", { name: /falta de Ana/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /falta de Cris/ })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Ocultar faltas" }).getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("registrar manda SÓ o id e tira só aquela falta", async () => {
    render(<FaltasSemRegistro shopId="loja-a" />);
    await verFaltas();
    const botao = await screen.findByRole("button", { name: /falta de Ana/ });
    await act(async () => {
      fireEvent.click(botao);
    });
    await waitFor(() => expect(mocks.registrar).toHaveBeenCalledTimes(1));
    expect(mocks.registrar.mock.calls[0]![0]).toEqual({ data: { appointmentId: "ag-1" } });
    expect(mocks.toastOk).toHaveBeenCalledWith("Falta registrada para cobrança.");
    await waitFor(() => expect(screen.queryByRole("button", { name: /falta de Ana/ })).toBeNull());
    expect(screen.getByRole("button", { name: /falta de Cris/ })).toBeTruthy();
  });

  it("registro que falha de novo (passageiro) mantém o aviso", async () => {
    mocks.registrar.mockResolvedValue({ ok: false, code: "X" });
    render(<FaltasSemRegistro shopId="loja-a" />);
    await verFaltas();
    const botao = await screen.findByRole("button", { name: /falta de Ana/ });
    await act(async () => {
      fireEvent.click(botao);
    });
    await waitFor(() => expect(mocks.toastErro).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: /falta de Ana/ })).toBeTruthy();
  });

  it("recusa permanente (não está mais em falta) avisa e tira da lista, sem 'tente de novo'", async () => {
    mocks.registrar.mockResolvedValue({ ok: false, code: "NAO_ESTA_EM_FALTA" });
    render(<FaltasSemRegistro shopId="loja-a" />);
    await verFaltas();
    const botao = await screen.findByRole("button", { name: /falta de Ana/ });
    await act(async () => {
      fireEvent.click(botao);
    });
    await waitFor(() => expect(mocks.toastInfo).toHaveBeenCalled());
    expect(mocks.toastErro).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("button", { name: /falta de Ana/ })).toBeNull());
  });

  it("leitura que falha NÃO vira 'nada pendente': aviso visível com conferir de novo", async () => {
    mocks.ler.mockRejectedValueOnce(new Error("rede"));
    render(<FaltasSemRegistro shopId="loja-a" />);
    expect(await screen.findByText(/Não foi possível conferir/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Conferir de novo" }));
    });
    await verFaltas();
    expect(await screen.findByRole("button", { name: /falta de Ana/ })).toBeTruthy();
    expect(mocks.ler).toHaveBeenCalledTimes(2);
  });

  it("sem acesso à loja não mostra nada", async () => {
    mocks.ler.mockResolvedValue({ ok: false, code: "SEM_ACESSO" });
    render(<FaltasSemRegistro shopId="loja-a" />);
    await waitFor(() => expect(mocks.ler).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("re-renders iguais não leem de novo; nova carga (atualizacao) relê", async () => {
    const carga1 = [{}];
    const { rerender } = render(<FaltasSemRegistro shopId="loja-a" atualizacao={carga1} />);
    await screen.findByRole("alert");
    for (let i = 0; i < 4; i++)
      rerender(<FaltasSemRegistro shopId="loja-a" atualizacao={carga1} />);
    expect(mocks.ler).toHaveBeenCalledTimes(1);
    rerender(<FaltasSemRegistro shopId="loja-a" atualizacao={[{}]} />);
    await waitFor(() => expect(mocks.ler).toHaveBeenCalledTimes(2));
  });

  it("varredura truncada SEM pendência nas recentes ainda avisa (não some calada)", async () => {
    mocks.ler.mockResolvedValue(resposta([], true));
    render(<FaltasSemRegistro shopId="loja-a" />);
    expect(await screen.findByText(/nem todas puderam ser conferidas/)).toBeTruthy();
  });

  it("varredura truncada avisa que há mais faltas para conferir", async () => {
    mocks.ler.mockResolvedValue(resposta([falta("ag-1", "Ana")], true));
    render(<FaltasSemRegistro shopId="loja-a" />);
    await verFaltas();
    expect(await screen.findByText(/confira também as mais antigas/)).toBeTruthy();
  });

  describe("variante chip (a Agenda)", () => {
    it("vira um chip com a contagem no nome, anunciado como status e com alvo de 44 px", async () => {
      render(<FaltasSemRegistro shopId="loja-a" variante="chip" />);
      const chip = await screen.findByRole("button", { name: /^2 faltas sem registro/ });
      expect(chip.className).toContain("h-11");
      expect(chip.closest('[role="status"]')).toBeTruthy();
      // pendência de trabalho, não erro: nada de alerta nem de vermelho cheio
      expect(screen.queryByRole("alert")).toBeNull();
      expect(chip.className).not.toContain("faltou");
      expect(screen.queryByRole("button", { name: /Registrar para cobrança/ })).toBeNull();
    });

    it("abre a lista numa janela, registra uma falta e o chip segue com as que restam", async () => {
      render(<FaltasSemRegistro shopId="loja-a" variante="chip" />);
      const chip = await screen.findByRole("button", { name: /^2 faltas sem registro/ });
      await act(async () => {
        fireEvent.click(chip);
      });
      expect(await screen.findByRole("dialog")).toBeTruthy();
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: /Registrar para cobrança a falta de Ana/ }),
        );
      });
      await waitFor(() => expect(mocks.registrar).toHaveBeenCalledTimes(1));
      // com a janela aberta o resto da página fica oculto para o leitor de tela: confere o chip assim mesmo
      expect(
        await screen.findByRole("button", { name: /^1 falta sem registro/, hidden: true }),
      ).toBeTruthy();
    });

    it("registrar a última falta fecha a janela e o chip some sem erro", async () => {
      mocks.ler.mockResolvedValue(resposta([falta("ag-1", "Ana")]));
      render(<FaltasSemRegistro shopId="loja-a" variante="chip" />);
      const chip = await screen.findByRole("button", { name: /^1 falta sem registro/ });
      await act(async () => {
        fireEvent.click(chip);
      });
      await act(async () => {
        fireEvent.click(
          await screen.findByRole("button", { name: /Registrar para cobrança a falta de Ana/ }),
        );
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(screen.queryByRole("button", { name: /faltas? sem registro/ })).toBeNull();
    });

    it("com 1 falta, o nome é no singular; sem falta, nada aparece", async () => {
      mocks.ler.mockResolvedValue(resposta([falta("ag-1", "Ana")]));
      const { unmount } = render(<FaltasSemRegistro shopId="loja-a" variante="chip" />);
      expect(await screen.findByRole("button", { name: /^1 falta sem registro/ })).toBeTruthy();
      unmount();
      mocks.ler.mockResolvedValue(resposta([]));
      render(<FaltasSemRegistro shopId="loja-a" variante="chip" />);
      await waitFor(() => expect(mocks.ler).toHaveBeenCalledTimes(2));
      // a resposta sem faltas já foi aplicada: o chip não volta
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByRole("button")).toBeNull();
    });

    it("não conseguir conferir continua sendo alerta (nunca vira 'nada pendente')", async () => {
      mocks.ler.mockRejectedValue(new Error("falhou"));
      render(<FaltasSemRegistro shopId="loja-a" variante="chip" />);
      expect(await screen.findByRole("alert")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Conferir de novo" })).toBeTruthy();
    });
  });
});
