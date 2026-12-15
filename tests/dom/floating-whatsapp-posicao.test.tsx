// O botão de suporte não pode cobrir a barra de abas da conta do cliente. A posição
// foi medida no Chromium; aqui fica a regra que escolhe onde ele fica.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rota = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock("@tanstack/react-router", () => ({
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({ matches: rota.ids.map((routeId) => ({ routeId })) }),
}));
vi.mock("@/components/logo-marca", () => ({ LogoMarca: () => <span /> }));

import { FloatingWhatsApp } from "@/components/public/FloatingWhatsApp";

function caixaDoBotao(ids: string[]): HTMLElement {
  rota.ids = ids;
  render(<FloatingWhatsApp />);
  act(() => vi.advanceTimersByTime(3000));
  return screen.getByRole("link", { name: "Falar conosco no WhatsApp" }).parentElement!;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("posição do botão de suporte", () => {
  // só a rota da tela, sem as rotas-pai: cada uma tem de bastar para a regra valer
  it.each([["/_authenticated/app"], ["/_authenticated/app/"], ["/_authenticated/app/perfil"]])(
    "em %s sobe acima da barra de abas, em todas as larguras",
    (id) => {
      const caixa = caixaDoBotao(["__root__", id]);

      expect(caixa).toHaveClass("bottom-24");
      expect(caixa.className).not.toMatch(/bottom-6|bottom-32/);
    },
  );

  it.each([["/"], ["/_authenticated/admin/clientes"], ["/_authenticated/appointments"]])(
    "em %s fica onde estava",
    (id) => {
      const caixa = caixaDoBotao(["__root__", id]);

      expect(caixa).toHaveClass("bottom-6", "md:bottom-32", "lg:bottom-6");
      expect(caixa).not.toHaveClass("bottom-24");
    },
  );
});
