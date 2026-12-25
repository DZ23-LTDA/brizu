import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

/**
 * Hidratação do /agendar, fatia 3: o cliente do Supabase chega DEPOIS da
 * primeira tela. Corridas da sessão: sair antes de ele chegar não assina nada;
 * sair depois cancela a assinatura; sem o cliente, a tela segue como visitante.
 */
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({
    options: opcoes,
    id: "/agendar/$shopSlug",
    useParams: () => ({ shopSlug: "loja" }),
    useLoaderData: () => ({ diasFechados: [], diasFechadosIncertos: false, catalogo: CATALOGO }),
  }),
  useRouter: () => ({ invalidate: vi.fn() }),
  Link: ({ children }: { children: ReactNode }) => <a href="#x">{children}</a>,
}));
vi.mock("@/components/vitrine/vitrine-isolada", () => ({
  VitrineCabecalho: () => <header>cabeçalho</header>,
  VitrineRodape: () => <footer>rodapé</footer>,
}));
vi.mock("@/lib/agenda/expediente/dias-fechados.functions", () => ({
  buscarEstadoDiasFechados: vi.fn(),
}));
vi.mock("@/lib/loja/barber-catalog.server", () => ({ getBarberCatalogProfile: vi.fn() }));
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: <T,>(fn: T) => fn,
}));
const { aviso } = vi.hoisted(() => ({ aviso: vi.fn() }));
vi.mock("@/lib/infra/logger", () => ({
  logger: { warn: aviso, error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const CATALOGO = {
  shop: { id: "loja-1", slug: "loja", name: "Loja", phone: null, timezone: "America/Sao_Paulo" },
  services: [
    { id: "s1", name: "Corte feminino", duration_minutes: 60, price: 90, category: "Cabelo" },
  ],
  profissionais: {},
  precos: [],
};

const sessao = vi.hoisted(() => ({
  resolver: (_: unknown) => {},
  rejeitar: (_: unknown) => {},
  assinar: vi.fn(),
  cancelar: vi.fn(),
  lerSessao: vi.fn(),
}));
vi.mock("@/integrations/supabase/client-sob-demanda", () => ({
  carregarSupabase: () =>
    new Promise((ok, erro) => {
      sessao.resolver = ok;
      sessao.rejeitar = erro;
    }),
}));
const cliente = {
  auth: {
    onAuthStateChange: (...a: unknown[]) => {
      sessao.assinar(...a);
      return { data: { subscription: { unsubscribe: sessao.cancelar } } };
    },
    getSession: () => {
      sessao.lerSessao();
      return Promise.resolve({ data: { session: null } });
    },
  },
};

const { Route } = await import("@/routes/agendar.$shopSlug");
const Tela = Route.options.component as () => ReactNode;

describe("/agendar: sessão com o cliente sob demanda", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    sessao.assinar.mockClear();
    sessao.cancelar.mockClear();
    sessao.lerSessao.mockClear();
    aviso.mockClear();
  });
  afterEach(cleanup);

  it("a tela aparece antes de o cliente chegar, com o serviço tocável", () => {
    render(<Tela />);
    const botao = screen.getByRole<HTMLButtonElement>("button", { name: /Corte feminino/ });
    expect(botao.disabled).toBe(false);
    expect(sessao.assinar).not.toHaveBeenCalled();
  });

  it("saiu da tela antes de o cliente chegar: não assina nem lê a sessão", async () => {
    const { unmount } = render(<Tela />);
    unmount();
    await act(async () => sessao.resolver(cliente));
    expect(sessao.assinar).not.toHaveBeenCalled();
    expect(sessao.lerSessao).not.toHaveBeenCalled();
    expect(sessao.cancelar).not.toHaveBeenCalled();
  });

  it("cliente chegou: assina uma vez, lê a sessão e cancela ao sair", async () => {
    const { unmount } = render(<Tela />);
    await act(async () => sessao.resolver(cliente));
    expect(sessao.assinar).toHaveBeenCalledTimes(1);
    expect(sessao.lerSessao).toHaveBeenCalledTimes(1);
    unmount();
    expect(sessao.cancelar).toHaveBeenCalledTimes(1);
  });

  it("cliente não carregou: avisa no log, segue como visitante e não quebra ao sair", async () => {
    const { unmount } = render(<Tela />);
    await act(async () => sessao.rejeitar(new Error("rede caiu")));
    expect(aviso).toHaveBeenCalledWith(
      "[agendar] cliente do Supabase não carregou; seguindo sem sessão",
      expect.any(Error),
    );
    expect(screen.getByRole("button", { name: /Corte feminino/ })).toBeTruthy();
    expect(() => unmount()).not.toThrow();
    expect(sessao.cancelar).not.toHaveBeenCalled();
  });
});
