// @vitest-environment jsdom
// No passo dos dados o resumo aparece uma vez só (o cartão do topo), o título
// aponta para ele para o leitor de tela, e "Trocar" tem 44 px em tela de toque.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: () => Promise.resolve({ data: { session: null } }) } },
}));
vi.mock("@/components/turnstile-widget", () => ({ TurnstileWidget: () => null }));
// null = a consulta falhou (previsão incerta); sem resposta = ainda consultando
const consulta = vi.hoisted(() => ({ resposta: null as null | { falhou: true } }));
vi.mock("@/lib/financeiro/pagamento-agendamento", async (original) => ({
  ...(await original<object>()),
  previsaoDaCobranca: () => (consulta.resposta ? Promise.resolve(null) : new Promise(() => {})),
}));

const { StepClientInfo } = await import("@/components/booking-wizard/StepClientInfo");
const { BookingProgress } = await import("@/components/booking-wizard/BookingProgress");

afterEach(() => {
  cleanup();
  consulta.resposta = null; // o mock volta a "consultando" mesmo se uma asserção falhar
});

const inicio = new Date("2026-12-20T13:00:00Z");
const slot = {
  start: inicio,
  end: new Date(inicio.getTime() + 1_800_000),
  iso: inicio.toISOString(),
  label: "10:00",
};
const service = { id: "s1", name: "Corte", price: 40 } as never;
const professional = { id: "p1", name: "Ana" } as never;

const resumo = (step: 3 | 6, trocas = {}) => (
  <BookingProgress
    step={step}
    service={service}
    professional={professional}
    date={inicio}
    slot={step === 6 ? slot : null}
    trocas={trocas}
  />
);
const dados = (
  <StepClientInfo
    shop={{ id: "l", slug: "loja", name: "Loja", timezone: "America/Sao_Paulo" } as never}
    service={service}
    professional={professional}
    slot={slot}
    authedUser={null}
    onBooked={() => {}}
    onHorarioOcupado={() => {}}
    onEnvio={() => ({ terminar: () => {}, confirmadoForaDaTela: () => {} })}
  />
);

describe("resumo no passo dos dados", () => {
  it("cada informação aparece uma vez, e o título aponta para o cartão do topo", () => {
    render(
      <>
        {resumo(6)}
        {dados}
      </>,
    );
    expect(screen.getAllByText("Corte")).toHaveLength(1);
    expect(screen.getAllByText("Ana")).toHaveLength(1);
    const id = screen
      .getByRole("heading", { name: "Seus dados" })
      .getAttribute("aria-describedby")!;
    const cartao = document.getElementById(id)!;
    for (const parte of ["Corte", "Ana", "20/12/2026", "10:00", "40,00"]) {
      expect(cartao.textContent).toContain(parte);
    }
    expect(screen.getByRole("region", { name: "Resumo do agendamento" })).toBe(cartao);
  });

  it("nos dados o cartão não fica preso ao topo (o teclado não cobre o campo)", () => {
    render(resumo(6));
    expect(screen.getByRole("region").className).not.toContain("sticky");
    cleanup();
    render(resumo(3));
    expect(screen.getByRole("region").className).toContain("sticky");
  });

  it("enquanto consulta o pagamento guarda a altura do cartão que vem depois (sem pular)", () => {
    render(dados);
    const aviso = screen.getByText("Verificando a forma de pagamento…");
    expect(aviso.parentElement?.className).toContain("min-h-[3.9rem]");
  });

  it("previsão incerta também guarda a altura (o aviso não encolhe o bloco)", async () => {
    consulta.resposta = { falhou: true };
    render(dados);
    const aviso = await screen.findByText(/Se esta loja cobrar online/);
    expect(aviso.parentElement?.className).toContain("min-h-[3.9rem]");
  });

  it("'Trocar' tem 44 px em tela de toque", () => {
    render(resumo(6, { servico: () => {} }));
    const c = screen.getByRole("button", { name: "Trocar serviço" }).className;
    expect(c).toContain("any-pointer-coarse:min-h-11");
    expect(c).toContain("any-pointer-coarse:min-w-11");
    expect(c).toContain("any-pointer-coarse:inline-flex");
    // a caixa basta: a sobra lateral invadiria a do "Trocar" vizinho
    expect(c).toContain("any-pointer-coarse:after:hidden");
  });
});
