import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { limparAbaDoSuporte, marcarAbaDoSuporte } from "@/lib/conta/aba-do-suporte";

// Item 1.165: termos, resgate, número e aparelho são perguntas à própria pessoa. Na aba do suporte nenhuma aparece: quem
// está ali é a equipe do Brizu, e o banco recusaria a resposta.
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: unknown) => ({ options: opcoes }),
  Outlet: () => <p>a tela</p>,
  useNavigate: () => vi.fn(),
}));
vi.mock("@/hooks/use-require-auth", () => ({
  useRequireAuth: () => ({ user: { id: "u1" }, loading: false }),
}));
vi.mock("@/hooks/use-aparelho-apresentado", () => ({ useAparelhoApresentado: () => true }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({
    contexts: [{ role: "owner", shopId: "l1" }],
    active: null,
    setActive: vi.fn(),
    loading: false,
    erro: null,
    recarregar: vi.fn(),
  }),
}));
vi.mock("@/components/aviso-senha-redefinida", () => ({ AvisoSenhaRedefinida: () => null }));
vi.mock("@/components/conta/confirme-que-e-voce", () => ({ ConfirmeQueEVoce: () => null }));
vi.mock("@/components/conta/aceite-dos-termos", () => ({
  AceiteDosTermos: () => <p>pergunta: termos</p>,
}));
vi.mock("@/components/conta/faixa-de-resgate", () => ({
  FaixaDeResgate: () => <p>pergunta: resgate</p>,
}));
vi.mock("@/components/conta/faixa-do-aparelho", () => ({
  FaixaDoAparelho: () => <p>pergunta: aparelho</p>,
}));
vi.mock("@/components/conta/faixa-do-numero", () => ({
  FaixaDoNumero: () => <p>pergunta: número</p>,
}));

import { Route } from "@/routes/_authenticated";

const Area = (Route as unknown as { options: { component: ComponentType } }).options.component;

afterEach(() => {
  cleanup();
  limparAbaDoSuporte();
});

describe("perguntas à própria pessoa", () => {
  it("aparecem para ela", () => {
    render(<Area />);
    expect(screen.getAllByText(/^pergunta: /)).toHaveLength(4);
  });

  it("ATAQUE: na aba do suporte nenhuma aparece, e a tela abre", () => {
    marcarAbaDoSuporte();
    render(<Area />);
    expect(screen.getByText("a tela")).toBeTruthy();
    expect(screen.queryAllByText(/^pergunta: /)).toHaveLength(0);
  });
});
