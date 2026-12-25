import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A caixa de cancelar da equipe diz se há valor pago online e pede a decisão. Só a dona
// recebe o id do pagamento, então só ela vê "Cancelar e devolver".
const m = vi.hoisted(() => ({
  pago: vi.fn(),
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

  it("sem resposta do servidor: não diz que devolveu nem que deixou de devolver", async () => {
    await cancelarComDevolucao(() => Promise.reject(new Error("rede")), DEV);
    expect(m.erro).toHaveBeenCalledWith(TEXTOS_DO_PAGO.cancelamentoIncerto);
    expect(TEXTOS_DO_PAGO.cancelamentoIncerto).not.toMatch(/nada foi devolvido/);
  });

  it.each([
    ["devolvida", "ok", TEXTOS_DO_PAGO.devolvido],
    ["pedida", "ok", TEXTOS_DO_PAGO.devolucaoPedida],
    ["falhou", "erro", TEXTOS_DO_PAGO.devolucaoFalhou],
    // resposta sem a situação nunca é dita como devolvida
    [undefined, "erro", TEXTOS_DO_PAGO.devolucaoFalhou],
  ] as const)("devolução %s: diz exatamente isso", async (devolucao, tom, texto) => {
    await cancelarComDevolucao(async () => ({ ok: true, idempotentHit: false, devolucao }), DEV);
    expect(m[tom]).toHaveBeenCalledWith(texto);
    expect(m.ok.mock.calls.length + m.erro.mock.calls.length + m.aviso.mock.calls.length).toBe(1);
  });

  it("já cancelado por outra pessoa: avisa que nada foi devolvido; recusado: não fala de devolução", async () => {
    await cancelarComDevolucao(async () => ({ ok: true, idempotentHit: true }), DEV);
    expect(m.aviso).toHaveBeenCalledWith(TEXTOS_DO_PAGO.jaEstavaCancelado);
    m.aviso.mockReset();
    await cancelarComDevolucao(async () => ({ ok: false }), DEV);
    for (const f of [m.ok, m.erro, m.aviso]) expect(f).not.toHaveBeenCalled();
  });

  it("nenhum texto promete devolução nem usa palavra de um ramo só", () => {
    const todos = Object.values(TEXTOS_DO_PAGO).map((t) => (typeof t === "function" ? t(1500) : t));
    for (const t of todos) {
      expect(t).not.toMatch(/\b(loja|corte|barbearia|sal[aã]o)\b/i);
      expect(t).not.toMatch(/será devolvido|vamos devolver|você receber/i);
    }
  });
});
