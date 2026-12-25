// @vitest-environment jsdom
// A regra de cancelamento e de faltas aparece no passo de dados, ANTES do botão
// que confirma o agendamento, com os números da loja.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: () => Promise.resolve({ data: { session: null } }) } },
}));
vi.mock("@/components/turnstile-widget", () => ({ TurnstileWidget: () => null }));
vi.mock("@/lib/financeiro/pagamento-agendamento", async (original) => ({
  ...(await original<object>()),
  previsaoDaCobranca: () =>
    Promise.resolve({ cobraOnline: false, valorCentavos: 0, meios: [] as string[] }),
}));
const leitura = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/lib/loja/politica-publica.functions", () => ({
  lerPoliticaPublica: (...a: unknown[]) => leitura.fn(...a),
}));

const { StepClientInfo } = await import("@/components/booking-wizard/StepClientInfo");

beforeEach(async () => {
  (await import("@/lib/loja/politica-em-cache"))._limparPoliticasEmCache();
});
afterEach(cleanup);

const inicio = new Date("2026-12-20T13:00:00Z");
const slot = {
  start: inicio,
  end: new Date(inicio.getTime() + 1_800_000),
  iso: inicio.toISOString(),
  label: "10:00",
};
const dados = (
  <StepClientInfo
    shop={{ id: "l", slug: "loja-x", name: "Loja", timezone: "America/Sao_Paulo" } as never}
    service={{ id: "s1", name: "Massagem", price: 120 } as never}
    professional={{ id: "p1", name: "Ana" } as never}
    slot={slot}
    authedUser={null}
    onBooked={() => {}}
    onHorarioOcupado={() => {}}
    onEnvio={() => ({ terminar: () => {}, confirmadoForaDaTela: () => {} })}
  />
);

describe("política à vista no passo de dados", () => {
  it("mostra a política da loja antes do botão de confirmar", async () => {
    leitura.fn.mockResolvedValue({
      politica: {
        janelaGratuitaHoras: 12,
        janelaParcialHoras: 2,
        percentualParcial: 25,
        percentualFalta: 50,
      },
      pedeSinal: false,
    });
    render(dados);
    const bloco = await screen.findByRole("region", { name: "Cancelamento e faltas" });
    expect(bloco.textContent).toContain("Cancele até 12 horas antes do horário sem custo.");
    expect(leitura.fn).toHaveBeenCalledWith({ data: { slug: "loja-x" } });
    const botao = await screen.findByRole("button", { name: /agendar|finalizar|confirmar/i });
    expect(bloco.compareDocumentPosition(botao) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("loja sem política: o formulário segue igual, sem bloco nem aviso", async () => {
    leitura.fn.mockResolvedValue({ politica: null, pedeSinal: false });
    render(dados);
    await screen.findByRole("button", { name: /agendar|finalizar|confirmar/i });
    await Promise.resolve();
    expect(screen.queryByTestId("politica-da-loja")).toBeNull();
    expect(screen.queryByTestId("politica-erro")).toBeNull();
  });

  it("leitura falhou: o formulário segue e o cliente é avisado de que não deu para ver", async () => {
    leitura.fn.mockImplementation(() => Promise.reject(new Error("rede")));
    render(dados);
    expect(await screen.findByTestId("politica-erro")).toBeTruthy();
    expect(screen.getByRole("button", { name: /agendar|finalizar|confirmar/i })).toBeTruthy();
  });

  it("o botão de confirmar já funciona enquanto a política carrega: o envio não depende dela", async () => {
    leitura.fn.mockReturnValue(new Promise(() => {}));
    render(dados);
    expect(screen.getByTestId("politica-reservada")).toBeTruthy();
    const botao = await screen.findByRole("button", { name: /agendar|finalizar|confirmar/i });
    expect((botao as HTMLButtonElement).disabled).toBe(false);
  });
});
