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

      expect(caixa).toHaveClass("bottom-[calc(6rem+env(safe-area-inset-bottom))]");
      expect(caixa.className).not.toMatch(/bottom-\[calc\(1\.5rem|bottom-\[calc\(8rem/);
    },
  );

  it("em toda posição soma a área segura do iPhone, para não ficar sob a barra de início", () => {
    for (const ids of [["/_authenticated/app/perfil"], ["/"]]) {
      cleanup();
      const caixa = caixaDoBotao(["__root__", ...ids]);
      const posicoes = caixa.className.split(/\s+/).filter((c) => /(^|:)bottom-/.test(c));

      expect(posicoes.length).toBeGreaterThan(0);
      for (const posicao of posicoes) expect(posicao).toContain("env(safe-area-inset-bottom)");
    }
  });

  it.each([["/"], ["/_authenticated/admin/clientes"], ["/_authenticated/appointments"]])(
    "em %s fica onde estava",
    (id) => {
      const caixa = caixaDoBotao(["__root__", id]);

      expect(caixa).toHaveClass(
        "bottom-[calc(1.5rem+env(safe-area-inset-bottom))]",
        "md:bottom-[calc(8rem+env(safe-area-inset-bottom))]",
        "lg:bottom-[calc(1.5rem+env(safe-area-inset-bottom))]",
      );
      expect(caixa).not.toHaveClass("bottom-[calc(6rem+env(safe-area-inset-bottom))]");
    },
  );
});
