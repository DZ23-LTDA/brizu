import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A caixa de cancelar da equipe diz se há valor pago online e pede a decisão. Só a dona
// recebe o id do pagamento, então só ela vê "Cancelar e devolver".
const m = vi.hoisted(() => ({
  pago: vi.fn(),
  estorno: vi.fn(),
  ok: vi.fn(),
  erro: vi.fn(),
  aviso: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: (a: unknown) => unknown) => (a: unknown) => fn(a),
}));
vi.mock("@/lib/financeiro/revenue-protection.functions", () => ({ previaDaFalta: vi.fn() }));
vi.mock("@/lib/financeiro/pago-no-cancelamento.functions", () => ({
  pagoDoAtendimento: (a: unknown) => m.pago(a),
}));
vi.mock("@/lib/financeiro/payments-api", () => ({
  paymentsClient: { requestRefund: (...a: unknown[]) => m.estorno(...a) },
}));
vi.mock("sonner", () => ({ toast: { success: m.ok, error: m.erro, warning: m.aviso } }));

import { ConfirmarFalta } from "@/components/agenda/confirmar-falta";
import { cancelarComDevolucao } from "@/lib/financeiro/devolver-no-cancelamento";
import { TEXTOS_DO_PAGO } from "@/lib/financeiro/pago-no-cancelamento";

const ALVO = { shopId: "loja-a", appointmentId: "ag-1", descricao: "Ana às 15:00" };
const confirmar = vi.fn();
const abrir = () =>
  render(
    <ConfirmarFalta
      alvo={ALVO}
      acao="cancelamento"
      onCancelar={() => {}}
      onConfirmar={confirmar}
    />,
  );
const botao = (name: string) => screen.queryByRole("button", { name }) as HTMLButtonElement | null;

beforeEach(() => {
  for (const f of [...Object.values(m), confirmar]) f.mockReset();
});
afterEach(cleanup);

describe("caixa de cancelar com valor pago online", () => {
  it("enquanto confere, não deixa cancelar", async () => {
    let soltar: (v: unknown) => void = () => {};
    m.pago.mockReturnValue(new Promise((ok) => (soltar = ok)));
    abrir();
    expect(screen.getByTestId("pago-no-cancelamento").textContent).toBe(TEXTOS_DO_PAGO.lendo);
    expect(botao("Cancelar atendimento")!.disabled).toBe(true);
    soltar({ ok: true, pago: null });
    await waitFor(() => expect(botao("Cancelar atendimento")!.disabled).toBe(false));
    expect(screen.getByTestId("pago-no-cancelamento").textContent).toBe("");
    expect(m.pago).toHaveBeenCalledTimes(1);
  });

  it("dona: lê o valor e escolhe entre devolver e manter", async () => {
    m.pago.mockResolvedValue({ ok: true, pago: { saldoCentavos: 1500, pagamentoId: "pag-1" } });
    abrir();
    await waitFor(() => expect(botao("Cancelar e devolver")).not.toBeNull());
    expect(screen.getByTestId("pago-no-cancelamento").textContent).toMatch(/R\$\s15,00 pagos/);
    expect(botao("Cancelar atendimento")).toBeNull();
    fireEvent.click(botao("Cancelar e devolver")!);
    expect(confirmar).toHaveBeenLastCalledWith(ALVO, { pagamentoId: "pag-1", saldoCentavos: 1500 });
    fireEvent.click(botao("Cancelar e manter o valor")!);
    expect(confirmar).toHaveBeenLastCalledWith(ALVO, null);
  });

  it("recepção e gerência: leem que cancelar não devolve, sem botão de devolver", async () => {
    m.pago.mockResolvedValue({ ok: true, pago: { saldoCentavos: 1500, pagamentoId: null } });
    abrir();
    await screen.findByText(/Só a pessoa responsável pelo estabelecimento pode devolver/);
    expect(botao("Cancelar e devolver")).toBeNull();
    fireEvent.click(botao("Cancelar atendimento")!);
    expect(confirmar).toHaveBeenLastCalledWith(ALVO, null);
  });

  it.each([
    ["recusa", () => Promise.resolve({ ok: false })],
    ["falha", () => Promise.reject(new Error("rede"))],
  ])("%s na conferência: avisa, e cancelar continua possível", async (_n, resposta) => {
    m.pago.mockImplementation(resposta);
    abrir();
    await screen.findByText(TEXTOS_DO_PAGO.indisponivel);
    expect(botao("Cancelar atendimento")!.disabled).toBe(false);
  });
});

describe("cancelar e devolver", () => {
  const DEV = { pagamentoId: "pag-1", saldoCentavos: 1500 };

  it("sem resposta do cancelamento: não devolve às cegas e avisa", async () => {
    await cancelarComDevolucao(() => Promise.reject(new Error("rede")), DEV);
    expect(m.estorno).not.toHaveBeenCalled();
    expect(m.erro).toHaveBeenCalledWith(TEXTOS_DO_PAGO.cancelamentoIncerto);
  });

  it("devolução que falha: diz que cancelou e que a devolução não foi confirmada", async () => {
    m.estorno.mockRejectedValue(new Error("refund_provider_unavailable"));
    await cancelarComDevolucao(async () => "feito", DEV);
    expect(m.erro).toHaveBeenCalledWith(TEXTOS_DO_PAGO.devolucaoFalhou);
    expect(m.ok).not.toHaveBeenCalled();
  });

  it("devolução pedida e ainda não confirmada não é dita como feita", async () => {
    m.estorno.mockResolvedValue({ status: "REFUND_PENDING" });
    await cancelarComDevolucao(async () => "feito", DEV);
    expect(m.ok).toHaveBeenCalledWith(TEXTOS_DO_PAGO.devolucaoPedida);
  });

  it("nenhum texto promete devolução nem usa palavra de um ramo só", () => {
    const todos = Object.values(TEXTOS_DO_PAGO).map((t) => (typeof t === "function" ? t(1500) : t));
    for (const t of todos) {
      expect(t).not.toMatch(/\b(loja|corte|barbearia|sal[aã]o)\b/i);
      expect(t).not.toMatch(/será devolvido|vamos devolver|você receber/i);
    }
  });
});
