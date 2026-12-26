import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// A prévia da falta é buscada UMA vez por atendimento. `useServerFn` pode devolver uma
// função nova a cada render (e o `alvo` pode ser um objeto novo a cada render do pai): isso
// não pode virar um laço de requisições enquanto a confirmação estiver aberta.

const previa = vi.hoisted(() => vi.fn());

vi.mock("@/lib/financeiro/pago-no-cancelamento.functions", () => ({
  pagoDoAtendimento: () => Promise.resolve({ ok: true, pago: null }),
}));
vi.mock("@tanstack/react-start", () => ({
  // identidade NOVA a cada chamada, de propósito
  useServerFn: (fn: (a: unknown) => unknown) => (a: unknown) => fn(a),
}));
vi.mock("@/lib/financeiro/revenue-protection.functions", () => ({
  previaDaFalta: (a: unknown) => previa(a),
}));

const { ConfirmarFalta } = await import("@/components/agenda/confirmar-falta");

afterEach(cleanup);

describe("ConfirmarFalta: prévia buscada uma vez por atendimento", () => {
  it("re-renders com função e alvo de identidade nova não buscam de novo", async () => {
    previa.mockReset().mockResolvedValue({
      ok: true,
      percent: 50,
      amount: 40,
      precoDoAtendimento: 80,
      jaRegistrada: false,
    });
    const alvo = () => ({ shopId: "loja-a", appointmentId: "ag-1", descricao: "Ana às 15:00" });
    const { rerender } = render(
      <ConfirmarFalta alvo={alvo()} onCancelar={() => {}} onConfirmar={() => {}} />,
    );
    await screen.findByText(/Cobrança prevista/);
    for (let i = 0; i < 5; i++) {
      rerender(<ConfirmarFalta alvo={alvo()} onCancelar={() => {}} onConfirmar={() => {}} />);
    }
    await screen.findByText(/Cobrança prevista/);
    expect(previa).toHaveBeenCalledTimes(1);
  });

  it("outro atendimento busca a prévia dele", async () => {
    previa.mockReset().mockResolvedValue({
      ok: true,
      percent: 0,
      amount: 0,
      precoDoAtendimento: 80,
      jaRegistrada: false,
    });
    const { rerender } = render(
      <ConfirmarFalta
        alvo={{ shopId: "loja-a", appointmentId: "ag-1", descricao: "Ana" }}
        onCancelar={() => {}}
        onConfirmar={() => {}}
      />,
    );
    await screen.findByText(/Sem cobrança/);
    rerender(
      <ConfirmarFalta
        alvo={{ shopId: "loja-a", appointmentId: "ag-2", descricao: "Bia" }}
        onCancelar={() => {}}
        onConfirmar={() => {}}
      />,
    );
    await screen.findByText(/Sem cobrança/);
    expect(previa).toHaveBeenCalledTimes(2);
    expect(previa.mock.calls[1]![0]).toEqual({ data: { shopId: "loja-a", appointmentId: "ag-2" } });
  });
});

describe("ConfirmarFalta: a conta com o valor já pago online", () => {
  const abrir = (p: Record<string, unknown>) => {
    previa.mockReset().mockResolvedValue({ ok: true, percent: 50, jaRegistrada: false, ...p });
    render(
      <ConfirmarFalta
        alvo={{ shopId: "loja-a", appointmentId: "ag-1", descricao: "Ana" }}
        onCancelar={() => {}}
        onConfirmar={() => {}}
      />,
    );
  };
  const conta = () =>
    [...document.querySelectorAll("dl > div")].map((d) =>
      (d.textContent ?? "").replace(/\u00a0/g, " "),
    );

  it("mostra valor da falta, já pago e a cobrar", async () => {
    abrir({ valor: 40, retido: 15.5, amount: 24.5 });
    await screen.findByText(/A cobrança é feita depois/);
    expect(conta()).toEqual([
      "Valor da falta (50% do atendimento)R$ 40,00",
      "Já pago online, fica com o estabelecimentoR$ 15,50",
      "A cobrarR$ 24,50",
    ]);
  });

  it("o sinal cobre a falta: diz que não há cobrança", async () => {
    abrir({ valor: 40, retido: 50, amount: 0 });
    await screen.findByText("O valor já pago cobre a falta: não há cobrança.");
    expect(conta()[2]).toBe("A cobrarR$ 0,00");
  });

  it("política sem cobrança: diz que o valor pago fica", async () => {
    abrir({ percent: 0, valor: 0, retido: 20, amount: 0 });
    await screen.findByText(/Sem cobrança.*20,00 pagos online ficam com o estabelecimento/);
    expect(conta()).toEqual([]);
  });
});
