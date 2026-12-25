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
import { emPainelInterno } from "@/lib/ui/painel-interno";

function caixaDoBotao(ids: string[]): HTMLElement {
  rota.ids = ids;
  render(<FloatingWhatsApp />);
  act(() => vi.advanceTimersByTime(3000));
  return screen.getByRole("button", { name: "Sofia, suporte do Brizu" }).parentElement!;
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

  // o fim das páginas do /app reserva espaço para um botão de 64 px: a mascote não passa disso
  it("no /app a mascote tem a altura do botão antigo; nas páginas públicas, a grande", () => {
    const noApp = caixaDoBotao(["__root__", "/_authenticated/app/fidelidade"]);
    const doApp = noApp.querySelector("button")!;
    expect(doApp).toHaveClass("h-16", "w-12");
    expect(doApp.className).not.toMatch(/h-20|sm:h-28/);

    cleanup();
    const publico = caixaDoBotao(["__root__", "/"]).querySelector("button")!;
    expect(publico).toHaveClass("h-20", "sm:h-28");
    expect(publico).not.toHaveClass("h-16");
  });

  it.each([["/"], ["/planos"], ["/buscar"]])("em %s fica onde estava", (id) => {
    const caixa = caixaDoBotao(["__root__", id]);

    expect(caixa).toHaveClass(
      "bottom-[calc(1.5rem+env(safe-area-inset-bottom))]",
      "md:bottom-[calc(8rem+env(safe-area-inset-bottom))]",
      "lg:bottom-[calc(1.5rem+env(safe-area-inset-bottom))]",
    );
    expect(caixa).not.toHaveClass("bottom-[calc(6rem+env(safe-area-inset-bottom))]");
  });
});

const botao = () => screen.queryByRole("button", { name: "Sofia, suporte do Brizu" });

describe("o botão de suporte só aparece fora dos painéis internos", () => {
  function montar(ids: string[]) {
    rota.ids = ids;
    render(<FloatingWhatsApp />);
    // o botão entra 3 s depois da tela, e o balão 2 s depois dele
    act(() => vi.advanceTimersByTime(6000));
  }

  // cada rota basta sozinha (sem a rota-pai), como nos casos do /app
  it.each([
    ["/_authenticated/admin"],
    ["/_authenticated/admin/hoje"],
    ["/_authenticated/admin/agenda"],
    ["/_authenticated/professional"],
    ["/_authenticated/professional/perfil"],
    ["/_authenticated/platform"],
    ["/_authenticated/platform/sofia-qualidade"],
  ])("em %s não renderiza nada", (id) => {
    montar(["__root__", "/_authenticated", id]);

    expect(botao()).toBeNull();
    expect(screen.queryByRole("complementary", { name: "Suporte ao cliente" })).toBeNull();
    expect(document.body.textContent).not.toContain("Suporte do Brizu");
  });

  it.each([
    ["/"],
    ["/planos"],
    ["/funcionalidades"],
    ["/sobre"],
    ["/buscar"],
    ["/_authenticated/app"],
    ["/_authenticated/app/perfil"],
    // nome parecido não é o painel: o prefixo vale só até a barra
    ["/_authenticated/administrador"],
    ["/_authenticated/professionals"],
  ])("em %s continua aparecendo", (id) => {
    montar(["__root__", id]);

    expect(botao()).not.toBeNull();
    expect(screen.getByRole("complementary", { name: "Suporte ao cliente" })).toBeTruthy();
  });

  it("na vitrine da loja segue escondido (a loja tem contato próprio)", () => {
    montar(["__root__", "/$slug"]);

    expect(botao()).toBeNull();
  });

  it("emPainelInterno reconhece só as três áreas", () => {
    expect(emPainelInterno(["__root__", "/_authenticated", "/_authenticated/admin/hoje"])).toBe(
      true,
    );
    expect(emPainelInterno(["/_authenticated/professional"])).toBe(true);
    expect(emPainelInterno(["/_authenticated/app/perfil", "/planos"])).toBe(false);
    expect(emPainelInterno([])).toBe(false);
  });
});
