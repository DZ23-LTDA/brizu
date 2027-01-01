// @vitest-environment jsdom
// Alvos, grade, barra de passos e o "afunda" do link público. O jsdom não calcula
// layout: aqui se trava o que as classes pedem (medido no navegador: 4, 3 e 2
// colunas e 44 px).
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<object>()),
  useServerFn: () => vi.fn(() => new Promise(() => {})),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => new Promise(() => {}) }) }) },
}));

const { StepDate, StepProfessional, StepService, StepTime } =
  await import("@/components/booking-wizard/BookingWizardSteps");
const { BarraDePassos } = await import("@/components/booking-wizard/BookingProgress");

afterEach(cleanup);

const TOQUE = "motion-safe:active:scale-[0.98]";

describe("toque nas escolhas", () => {
  it("serviço, profissional e dia afundam ao toque, menos para quem pediu menos movimento", () => {
    render(
      <>
        <StepService
          services={[{ id: "s", name: "Corte", price: 40, duration_minutes: 30 } as never]}
          precos={[]}
          onPick={() => {}}
        />
        <StepProfessional
          shopId="loja-1"
          professionals={[{ id: "p", name: "Ana" } as never]}
          onPick={() => {}}
        />
        <StepDate tz="America/Sao_Paulo" date={null} onPick={() => {}} />
      </>,
    );
    const nomes = [/Corte/, /Sem preferência/, /Ana/];
    for (const nome of nomes) {
      expect(screen.getByRole("button", { name: nome }).className).toContain(TOQUE);
    }
    const dias = screen.getAllByRole("button").filter((b) => b.className.includes("min-w-[64px]"));
    expect(dias.length).toBeGreaterThan(0);
    for (const d of dias) expect(d.className).toContain(TOQUE);
  });
});

describe("barra de passos", () => {
  it("uma parte por passo, preenchida até o atual, fora da leitura de tela", () => {
    const { container } = render(<BarraDePassos atual={2} total={3} />);
    const barra = container.firstElementChild!;
    expect(barra.getAttribute("aria-hidden")).toBe("true");
    expect([...barra.children].map((p) => p.className.includes("bg-primary"))).toEqual([
      true,
      true,
      false,
    ]);
  });
});

describe("botões do agendamento em tela de toque", () => {
  it("'Trocar data' tem 44 px com ponteiro grosso (medido no navegador: 44)", () => {
    render(
      <StepTime
        tz="America/Sao_Paulo"
        service={{ id: "s", shop_id: "l", duration_minutes: 30 } as never}
        professional={{ id: "p", name: "Ana" } as never}
        professionals={[]}
        date={new Date()}
        onPick={() => {}}
        onTrocarData={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "Trocar data" }).className).toContain(
      "any-pointer-coarse:h-11",
    );
  });
});

describe("esqueleto da grade", () => {
  it("usa as mesmas colunas e a altura do botão", () => {
    render(
      <StepTime
        tz="America/Sao_Paulo"
        service={{ id: "s", shop_id: "l", duration_minutes: 30 } as never}
        professional={{ id: "p", name: "Ana" } as never}
        professionals={[]}
        date={new Date()}
        onPick={() => {}}
      />,
    );
    const barra = screen.getAllByTestId("esqueleto-de-horario")[0]!;
    expect(barra.className).toContain("h-11");
    expect(barra.parentElement!.className).toContain("repeat(auto-fill");
  });
});
