// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Página da loja no celular: "Agendar agora" continua à mão no pé da tela, só
// quando a loja recebe agendamento online.

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  perfil: {} as Record<string, unknown>,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return { ...opcoes, useLoaderData: () => mocks.perfil };
  },
  notFound: () => new Error("404"),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@/components/vitrine/vitrine-isolada", () => ({
  VitrineCabecalho: () => null,
  VitrineRodape: () => <footer>rodapé</footer>,
}));
vi.mock("@/components/shop/shop-reviews", () => ({ ShopReviews: () => null }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

await import("@/routes/$slug");

const LOJA = {
  slug: "espaco-aurora",
  name: "Espaço Aurora",
  shop_id: "loja-a",
  claim_state: "CLAIMED",
  booking_enabled: true,
  services: [],
  professionals: [],
  opening_hours: {},
  ramos: [],
  amenities: [],
  payment_methods: [],
  vitrine: { recompensas: [], planos: [], pacotes: [], promocoes: [] },
  noticias: [],
};

function abrir(extra: Record<string, unknown> = {}) {
  mocks.perfil = { ...LOJA, ...extra };
  const Pagina = mocks.componente!;
  return render(<Pagina />);
}

afterEach(cleanup);

describe("página da loja: Agendar fixo no celular", () => {
  it("loja com agendamento: barra depois do rodapé, para a mesma agenda do cartão", () => {
    abrir();
    const barra = screen.getByTestId("barra-de-agendar");
    expect(
      within(barra)
        .getByRole("link", { name: /agendar agora/i })
        .getAttribute("href"),
    ).toBe("/agendar/espaco-aurora");
    expect(barra.previousElementSibling?.tagName).toBe("FOOTER");
    // só abaixo de lg, grudada no pé, e some com um campo em foco
    for (const classe of [
      "sticky",
      "bottom-0",
      "lg:hidden",
      "group-has-[input:focus]/vitrine:hidden",
      "group-has-[textarea:focus]/vitrine:hidden",
      "group-has-[select:focus]/vitrine:hidden",
      "[@media(max-height:400px)]:hidden",
    ])
      expect(barra.classList.contains(classe), classe).toBe(true);
    expect(barra.parentElement?.classList.contains("group/vitrine")).toBe(true);
    // PH-17: abaixo de lg o foco e as âncoras param acima da barra, sem ficar atrás dela
    expect(barra.parentElement?.classList.contains("max-lg:[html:has(&)]:scroll-pb-24")).toBe(true);
    // no celular só a barra: o botão do cartão só aparece de lg para cima ou em tela baixa
    const [doCartao, ...resto] = screen
      .getAllByRole("link", { name: /agendar agora/i })
      .filter((a) => !barra.contains(a));
    expect(resto).toHaveLength(0);
    expect(doCartao).toBeDefined();
    for (const classe of ["hidden", "lg:inline-flex", "[@media(max-height:400px)]:inline-flex"])
      expect(doCartao!.classList.contains(classe), classe).toBe(true);
    expect(doCartao!.classList.contains("inline-flex")).toBe(false);
  });

  it.each([
    ["sem agendamento online", { booking_enabled: false }],
    ["sem loja no sistema", { shop_id: null }],
    ["perfil não reivindicado", { claim_state: "UNCLAIMED" }],
  ])("%s: nem barra nem botão", (_caso, extra) => {
    abrir(extra);
    expect(screen.queryByTestId("barra-de-agendar")).toBeNull();
    expect(screen.queryByRole("link", { name: /agendar agora/i })).toBeNull();
    // sem barra, sem folga no pé da rolagem
    expect(document.querySelector(".group\\/vitrine")?.className).not.toContain("scroll-pb");
  });
});
