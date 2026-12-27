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
const { BarraDePassos, BookingProgress } =
  await import("@/components/booking-wizard/BookingProgress");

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
const service = { id: "s1", name: "Corte", price: 40, precoEmTexto: "R$ 40,00" } as never;
const professional = { id: "p1", name: "Ana" } as never;

const resumo = (step: 3 | 6, trocas = {}) => (
  <BookingProgress
    fuso="America/Sao_Paulo"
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
    const aviso = await screen.findByText(/Se este estabelecimento cobrar online/);
    expect(aviso.parentElement?.className).toContain("min-h-[3.9rem]");
  });

  it("PH-20: diz para que servem os dados e leva à Política, em nova aba, antes do botão", () => {
    render(dados);
    const frase = screen.getByTestId("finalidade-dos-dados");
    expect(frase.textContent).toContain(
      "Seu nome e telefone vão para o estabelecimento, para marcar este horário",
    );
    // não promete uso exclusivo: a política tem outras finalidades (faturamento,
    // atendimento) e a integração opcional com o Google Contatos
    expect(frase.textContent).not.toMatch(/(^|\s)só(\s|$)|somente|apenas/);
    expect(frase.textContent).toContain("Os demais usos e com quem compartilhamos estão na");
    const link = screen.getByRole("link", {
      name: /^Política de privacidade\s*\(abre em nova aba\)$/,
    });
    expect(link.getAttribute("href")).toBe("/politica");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    const botao = screen.getByRole("button", { name: /Finalizar agendamento/ });
    expect(frase.compareDocumentPosition(botao) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("PH-14: minúscula de frase no título do pagamento e no botão final", () => {
    render(dados);
    expect(screen.getByText("Forma de pagamento")).toBeTruthy();
    expect(screen.queryByText(/Forma de Pagamento|Finalizar Agendamento/)).toBeNull();
  });

  it("PH-13: o trilho das etapas que faltam tem contraste (token do contorno de campo)", () => {
    const { container } = render(<BarraDePassos atual={2} total={4} />);
    const classes = [...container.querySelectorAll("span")].map((p) => p.className);
    expect(classes).toHaveLength(4);
    // feitas em primary; as que faltam no token do contorno de campo (3:1 nos dois temas)
    expect(classes.filter((c) => c.includes("bg-primary"))).toHaveLength(2);
    expect(classes.filter((c) => c.includes("bg-input"))).toHaveLength(2);
    expect(classes.some((c) => c.includes("bg-muted"))).toBe(false);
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
